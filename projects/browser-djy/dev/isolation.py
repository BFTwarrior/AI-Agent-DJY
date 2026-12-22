import time
import asyncio, json, os, struct, subprocess, sys, threading, uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

root = Path(sys.argv[1]).resolve()
browser = 'chrome'
origin = json.loads((root / 'origins.json').read_text())[browser]
url = 'http://localhost:1421/'
launcher = str(uuid.uuid4())
original = str(uuid.uuid4())
children = []
events = []


def send(p, obj):
	raw = json.dumps(obj, separators=(',', ':')).encode()
	p.stdin.write(struct.pack('<I', len(raw)) + raw)
	p.stdin.flush()


def read(p):
	size = p.stdout.read(4)
	if size:
		return json.loads(p.stdout.read(struct.unpack('<I', size)[0]))


def start(key, owner=None, expires=0):
	host = 'launcher' if key == launcher else 'localhost'
	p = subprocess.Popen(
		[root / 'DJY.Host.exe', 'chrome-extension://' + origin + '/'], stdin=subprocess.PIPE, stdout=subprocess.PIPE
	)
	children.append(p)
	send(
		p,
		dict(
			protocol=10, bridgeVersion='1.1.4', browser=browser, host=host, url=url, connectionId=key, launcherId=launcher, owner=owner, expires=expires
		),
	)
	assert read(p)['connected']

	# Simulate extension responses while exercising the packaged host, pipes, CLI and MCP.
	def respond():
		while job := read(p):
			if job.get('commitLease'):
				send(p, dict(id=job['id'], result={'committed': True}))
				continue
			assert 'capability' not in job
			events.append((key, job.get('owner')))
			if job.get('manage') == 'resolve':
				assert job.get('site') == 'localhost'
				result = dict(status='resolved', url=url, tabId=1)
			elif job.get('manage') == 'recover':
				result = dict(connectionId=original, browser=browser, ready=True, reused=True)
			elif job.get('manage') == 'cleanup':
				result = dict(dryRun=job['dryRun'], closed=0)
			elif job.get('manage') == 'close':
				result = dict(error='protected_tab')
			elif 'open' in job:
				# Same URL already exists. Never create a fallback for another owner.
				result = dict(error='tab_owned_by_other')
			elif job.get('steps'):
				result = dict(status='complete',completed=len(job['steps']))
			elif job.get('release'):
				result = dict(released=True)
			elif job.get('acquire'):
				result = dict(connectionId=key, browser=browser, ready=True, reused=True)
			else:
				result = dict(action='wait', elapsedMs=200)
			send(p, dict(id=job['id'], result=result))

	threading.Thread(target=respond, daemon=True).start()
	return p


def cli(session, *commands):
	# Use separate private files and independent processes, including first-use races.
	file = root / 'runtime' / 'test-sessions' / (session + '.session')
	result = subprocess.run(
		[os.environ['COMSPEC'], '/d', '/c', 'cli.cmd', '--session-file', str(file)],
		cwd=root,
		env={**os.environ, 'CODEX_THREAD_ID': str(uuid.uuid4()), 'DJY_SESSION_ID': ''},
		text=True,
		input=''.join(json.dumps(cmd) + '\n' for cmd in commands),
		capture_output=True,
		timeout=20,
	)
	assert result.stdout, result.stderr[-700:]
	return [json.loads(line) for line in result.stdout.splitlines()]


async def mcp_check(session):
	params = StdioServerParameters(
		command=str(root / 'python/python.exe'),
		args=['-B', str(root / 'djy.py'), '--cli-mcp'],
		env={'DJY_SESSION_ID': (root / 'runtime' / 'test-sessions' / (session + '.session')).read_text()},
	)
	async with stdio_client(params) as (rd, wr), ClientSession(rd, wr) as client:
		await client.initialize()
		names = {tool.name for tool in (await client.list_tools()).tools}
		assert {'browser_link_list', 'browser_link_release', 'browser_link_release_all'} <= names
		assert 'browser_link_sequence' in names and 'browser_sequence' in names
		seq = await client.call_tool('browser_link_sequence', dict(connectionId=original,steps=[dict(action='wait',durationMs=1)]))
		assert seq.structured_content['completed']==1
		resolved = await client.call_tool('browser_link_resolve', {'browser': browser, 'launcherId': launcher, 'site': 'localhost'})
		assert resolved.structured_content == dict(status='resolved', url=url, tabId=1, launcherId=launcher, browser=browser)
		result = await client.call_tool('browser_link_list', {})
		assert any(t['launcherId'] == launcher and t['bridgeVersion'] == '1.1.4' for t in result.structured_content['launchers'])
		assert any(t.get('connectionId') == original and t['ownership'] == 'mine' for t in result.structured_content['tabs'])
		released = await client.call_tool('browser_link_release', {'connectionId': original})
		assert released.structured_content['released']


try:
	start(launcher)
	tab = start(original)
	clients = [str(uuid.uuid4()), str(uuid.uuid4())]
	acquire = dict(command='link_acquire', launcherId=launcher, url=url, browser=browser)
	with ThreadPoolExecutor(2) as pool:
		results = list(pool.map(lambda client: cli(client, acquire)[0], clients))
	# Exactly one owner, no duplicate creation for a competing conversation.
	ids = [item.get('result',{}).get('connectionId') for item in results]
	assert ids.count(original) == 1 and ids.count(None) == 1, results
	assert results[ids.index(None)].get('error') == 'tab_owned_by_other', results
	a, b = clients if ids[0] == original else clients[::-1]
	resolved = cli(a, dict(command='link_resolve', browser=browser, launcherId=launcher, site='localhost'))[0]
	assert resolved['ok'] and resolved['result']['tabId'] == 1
	owner = next(o for key, o in events if key == original)
	other = next(o for key, o in events if key == launcher)
	assert owner != other
	tab.stdin.close()
	tab.wait(timeout=3)
	tab = start(original, owner, int(time.time() * 1000) + 50000)
	# A distinct CLI process must recover the same tab and renew its lease.
	recovered, preview, protected = cli(a, {**acquire, 'command':'link_recover'},
		dict(command='link_cleanup',browser=browser,launcherId=launcher),
		dict(command='link_close',connectionId=original))
	assert recovered['result']['connectionId'] == original
	assert preview['result'] == {'dryRun':True,'closed':0}
	assert protected.get('error') == 'protected_tab'
	batch = dict(command='link_sequence',connectionId=original,steps=[dict(action='wait',durationMs=2)]*3)
	assert cli(a,batch)[0]['result']['completed']==3
	count = len(events)
	commands = [dict(command='link_' + name, connectionId=original) for name in ['capture', 'disconnect', 'release']]
	commands.append(batch)
	commands.append(dict(command='link_action', connectionId=original, input=dict(action='click', x=23, y=20)))
	listing, *blocked = cli(b, dict(command='link_list'), *commands)
	assert original not in str(listing)
	assert all(item.get('error') == 'tab_owned_by_other' for item in blocked), blocked
	assert len(events) == count
	asyncio.run(mcp_check(a))
	assert cli(b, dict(command='link_capture', connectionId=original))[0]['ok']
	tab.stdin.close()
	tab.wait(timeout=3)
	start(original, owner, int(time.time() * 1000) - 1000)
	assert cli(b, dict(command='link_capture', connectionId=original))[0]['ok']
	print('PASS lifecycle routing, race, no duplicate, sequence, five denials, hidden ID, reconnect, CLI/MCP continuity, release, expiry')
finally:
	failed_cleanup = []
	for child in children:
		try:
			try:
				child.stdin.close()
				child.wait(timeout=4)
			except (OSError, subprocess.TimeoutExpired):
				if child.poll() is None:
					child.kill()
				child.wait(timeout=4)
		except (OSError, subprocess.TimeoutExpired):
			failed_cleanup.append(child.pid)
	if failed_cleanup:
		raise RuntimeError(f'Host cleanup failed: {failed_cleanup}')
