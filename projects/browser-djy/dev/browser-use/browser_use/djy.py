"""Browser Use CLI and MCP transport for existing Browser-DJY extension sessions."""

import argparse
import asyncio
import json
import os
import sys
from pathlib import Path

from mcp import ClientSession, StdioServerParameters, types
from mcp.client.stdio import stdio_client

LINK_TOOLS = {'browser_link_' + op for op in ('list', 'open', 'capture', 'sequence', 'action', 'disconnect', 'release', 'release_all', 'acquire', 'close', 'cleanup', 'recover', 'resolve')}
SLOT_TOOLS = {'browser_' + op for op in ('start', 'status', 'list_pages', 'open_page', 'pointer_action', 'sequence', 'capture', 'stop')}
PROBE = 'browser_link_probe'


def conversation_id() -> str | None:
	"""Only use conversation-scoped identities, never a shared profile or working directory."""
	zcode = os.getenv('ZCODE_SESSION_ID', '').strip()
	if zcode:
		return os.getenv('CLAUDE_SESSION_ID', '').strip() or zcode
	for name in ('DJY_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_SESSION_ID'):
		value = os.getenv(name, '').strip()
		if value:
			return value
	return None


def file_session(path: Path) -> str:
	"""Atomically initialize a caller-selected private file. Never share a default across chats."""
	import re
	import secrets
	import tempfile

	if not path.is_absolute():
		raise ValueError('session_file_must_be_absolute')
	path.parent.mkdir(parents=True, exist_ok=True)
	if not path.exists():
		with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
			stream.write(secrets.token_hex(32).encode('ascii'))
		temp = Path(stream.name)
		try:
			# The Windows runtime uses no-replace rename for concurrent first use.
			if os.name == 'nt':
				temp.rename(path)
			else:
				os.link(temp, path)
		except FileExistsError:
			pass
		finally:
			temp.unlink(missing_ok=True)
	with path.open('rb') as stream:
		value = stream.read(65)
	if not re.fullmatch(rb'[a-f0-9]{64}', value):
		raise ValueError('invalid_session_file')
	return value.decode('ascii')


def session_token(root: Path) -> str:
	"""Use a DPAPI-protected installation key across short-lived CLI invocations."""
	import hashlib
	import hmac
	import secrets
	import tempfile

	# Bind each transport process to one conversation. Use a dedicated MCP process per conversation.
	thread = conversation_id()
	if not thread:
		return secrets.token_hex(32)
	import win32crypt

	directory = root / 'runtime' / 'identity'
	directory.mkdir(parents=True, exist_ok=True)
	key = directory / 'user.key'
	if not key.exists():
		encrypted = win32crypt.CryptProtectData(secrets.token_bytes(32), 'Browser-DJY', None, None, None, 1)
		with tempfile.NamedTemporaryFile(dir=directory, delete=False) as file:
			file.write(encrypted)
		temp = Path(file.name)
		try:
			temp.rename(key)  # On Windows rename fails if another process won initialization.
		except FileExistsError:
			temp.unlink(missing_ok=True)
	secret = win32crypt.CryptUnprotectData(key.read_bytes(), None, None, None, 1)[1]
	return hmac.new(secret, thread.encode('utf8'), hashlib.sha256).hexdigest()


class Bridge:
	def __init__(self, session: ClientSession, tools: list[types.Tool], *, include_slots: bool = False):
		self.session = session
		self.launch: tuple[Path, dict[str, str]] | None = None
		allowed = LINK_TOOLS | SLOT_TOOLS if include_slots else LINK_TOOLS
		self.tools = [tool for tool in tools if tool.name in allowed]
		self.names = {tool.name for tool in self.tools}
		self.tools.append(
			types.Tool(
				name=PROBE,
				description='Check existing tabs concurrently with a 200 ms wait. Does not switch tabs.',
				input_schema={
					'type': 'object',
					'properties': {'browser': {'enum': ['edge', 'chrome']}, 'expected': {'type': 'integer', 'minimum': 1}},
					'additionalProperties': False,
				},
			)
		)

	async def probe(self, browser: str, expected: int | None = None) -> dict:
		if expected is not None and (type(expected) is not int or expected < 1):
			raise ValueError('invalid expected count')
		if browser not in {'edge', 'chrome'}:
			raise ValueError('invalid browser')
		listing = await self.session.call_tool('browser_link_list', read_timeout_seconds=6)
		if listing.is_error or listing.structured_content is None:
			raise RuntimeError('link_list failed')

		async def check(tab: dict) -> dict:
			# Report foreign ownership without exposing or probing the connection ID.
			if tab.get('ownership') == 'occupied':
				return {**tab, 'status': 'occupied'}
			if not tab['ready']:
				return {**tab, 'status': 'busy'}
			try:
				async with asyncio.timeout(5):
					result = await self.session.call_tool(
						'browser_link_action',
						{'connectionId': tab['connectionId'], 'input': {'action': 'wait', 'durationMs': 200}},
					)
				data = result.structured_content or {}
				if not result.is_error and data.get('action') == 'wait':
					return {
						**tab,
						'status': 'ok',
						'elapsedMs': data.get('elapsedMs'),
						'page': data.get('page'),
						'pointer': data.get('pointer'),
					}
				return {**tab, 'status': 'error'}
			except TimeoutError:
				return {**tab, 'status': 'timeout'}
			except Exception as error:
				return {**tab, 'status': 'error', 'reason': type(error).__name__}

		tabs = await asyncio.gather(*(check(t) for t in listing.structured_content['tabs'] if t['browser'] == browser))
		count_ok = bool(tabs) if expected is None else len(tabs) == expected
		return {'browser': browser, 'expected': expected, 'ok': count_ok and all(t['status'] == 'ok' for t in tabs), 'tabs': tabs}

	async def call(self, name: str, arguments: dict) -> types.CallToolResult:
		if name == PROBE:
			data = await self.probe(arguments.get('browser', 'edge'), arguments.get('expected'))
			return types.CallToolResult(
				content=[types.TextContent(type='text', text=json.dumps(data))], structured_content=data, is_error=not data['ok']
			)
		if name not in self.names:
			raise ValueError('unknown_command')
		if name == 'browser_start' and self.launch:
			# Windows MCP jobs terminate descendants when stdio closes. Launch the dedicated
			# browser from our own short-lived CLI helper, with the same owner and slot lock.
			import subprocess

			root, env = self.launch
			result = await asyncio.to_thread(
				subprocess.run,
				[str(root / 'bin/node.exe'), str(root / 'src/cli.js')],
				cwd=root, env=env, input=json.dumps({**arguments, 'command': name}) + '\n',
				capture_output=True, encoding='utf-8', timeout=60,
			)
			reply = json.loads(result.stdout)
			data = reply.get('result')
			message = json.dumps(data) if reply['ok'] else reply['error']
			return types.CallToolResult(
				content=[types.TextContent(type='text', text=message)], structured_content=data, is_error=not reply['ok']
			)
		return await self.session.call_tool(name, arguments, read_timeout_seconds=65)


async def json_lines(bridge: Bridge, *, stable: bool = True) -> int:
	"""Keep the Browser-DJY command-per-line contract, including PNG responses."""
	failed = False
	while line := await asyncio.to_thread(sys.stdin.readline):
		if not line.strip():
			continue
		try:
			request = json.loads(line)
			if not isinstance(request, dict) or not isinstance(request.get('command'), str):
				raise ValueError('invalid_arguments')
			name = request.pop('command').removeprefix('browser_')
			# Never grant a lease to an unidentified short-lived CLI process.
			if not stable and name not in ('link_list', 'link_probe', 'status'):
				raise ValueError('session_required_use_cli_--new-session')
			result = await bridge.call('browser_' + name, request)
			data = dict(result.structured_content or {})
			if result.is_error and name != 'link_probe':
				message = next((part.text for part in result.content if isinstance(part, types.TextContent)), 'operation_failed')
				response = {'ok': False, 'error': message}
			else:
				for part in result.content:
					if isinstance(part, types.ImageContent):
						data['image'] = part.model_dump(by_alias=True, exclude_none=True)
				response = {'ok': not result.is_error, 'result': data}
		except json.JSONDecodeError:
			response = {'ok': False, 'error': 'invalid_json'}
		except ValueError as error:
			response = {'ok': False, 'error': str(error)}
		except Exception:
			response = {'ok': False, 'error': 'transport_error'}
		failed |= not response['ok']
		print(json.dumps(response), flush=True)
	# Separate CLI invocations can belong to one conversation. The host Stop
	# hook or an explicit release_all ends that conversation's lease.
	return int(failed)


async def run(args: argparse.Namespace) -> int:
	root = Path(args.runtime).resolve()
	node = root / 'bin' / 'node.exe'
	server = root / 'src' / 'mcp-server.js'
	if not node.is_file() or not server.is_file():
		raise SystemExit('Expected Browser-DJY runtime with bin/node.exe and src/mcp-server.js')
	params = StdioServerParameters(
		command=str(node),
		args=[str(server)],
		cwd=str(root),
		env={
			k: v
			for k, v in os.environ.items()
			if k
			in (
				'DJY_BROWSER_RUNTIME',
				'DJY_CHROME_EXECUTABLE',
				'DJY_EDGE_EXECUTABLE',
				'DJY_BROWSER_EXECUTABLE',
				'MARKETX_BROWSER_RUNTIME',
				'PROGRAMFILES',
				'PROGRAMFILES(X86)',
				'LOCALAPPDATA',
			)
		},
	)
	assert params.env is not None
	params.env['DJY_CAPABILITY'] = session_token(root)
	async with stdio_client(params) as (reader, writer), ClientSession(reader, writer) as session:
		info = await session.initialize()
		if info.server_info.name != 'Browser-DJY':
			raise RuntimeError('Unexpected MCP server')
		bridge = Bridge(session, (await session.list_tools()).tools, include_slots=args.include_slots)
		if args.include_slots and sys.platform == 'win32':
			env = {k: os.environ[k] for k in ('SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA') if k in os.environ}
			bridge.launch = (root, {**env, **params.env})
		if bridge.names != (LINK_TOOLS | SLOT_TOOLS if args.include_slots else LINK_TOOLS):
			raise RuntimeError('Incomplete Browser-DJY extension tool set')
		if args.json_lines:
			return await json_lines(bridge, stable=bool(conversation_id()))
		if args.cli_mcp:
			from browser_use.mcp.cli_mcp import CLIMCPServer
			try:
				await CLIMCPServer(bridge=bridge).run()
			finally:
				if 'browser_link_release_all' in bridge.names:
					try:
						await bridge.call('browser_link_release_all', {})
					except Exception:
						pass
			return 0
		result = await bridge.call('browser_link_' + args.operation, args.arguments)
		if args.operation == 'probe':
			print(json.dumps(result.structured_content))
		else:
			print(result.model_dump_json(by_alias=True, exclude_none=True))
		return int(result.is_error or (args.operation == 'probe' and not (result.structured_content or {}).get('ok')))


def main(argv: list[str]) -> int:
	parser = argparse.ArgumentParser(prog='browser-use --djy')
	identity = parser.add_mutually_exclusive_group()
	identity.add_argument('--session-file', type=Path, help='Private absolute file path unique to this conversation')
	identity.add_argument('--new-session', action='store_true', help='Generate a private per-conversation identifier')
	identity.add_argument('--session', help='Reuse the same identifier across processes')
	parser.add_argument('--runtime', default=os.environ.get('DJY_RUNTIME'))
	mode = parser.add_mutually_exclusive_group()
	mode.add_argument('--cli-mcp', action='store_true')
	mode.add_argument('--json-lines', action='store_true')
	parser.add_argument('--include-slots', action='store_true', help='Also expose dedicated browser sessions')
	parser.add_argument(
		'operation',
		choices=['list', 'probe', 'open', 'capture', 'sequence', 'action', 'disconnect', 'release', 'release_all', 'acquire', 'close', 'cleanup', 'recover', 'resolve'],
		default='list',
		nargs='?',
	)
	parser.add_argument('arguments', nargs='?', default='{}', type=str)
	args = parser.parse_args(argv)
	if args.new_session:
		import secrets

		print(secrets.token_hex(32))
		return 0
	if args.session_file is not None:
		try:
			args.session = file_session(args.session_file)
		except (OSError, ValueError):
			parser.error('invalid_session_file')
	if args.session is not None:
		if not args.session.strip():
			parser.error('Empty session')
		os.environ['DJY_SESSION_ID'] = args.session
		os.environ.pop('ZCODE_SESSION_ID', None)
	if not args.cli_mcp and not args.json_lines and args.operation not in ('list', 'probe') and not conversation_id():
		parser.error('session_required_use_cli_--new-session')
	if not args.runtime:
		parser.error('Supply --runtime or set DJY_RUNTIME')
	try:
		args.arguments = json.loads(args.arguments)
	except ValueError:
		parser.error('Expected a JSON object')
	if not isinstance(args.arguments, dict):
		parser.error('Expected a JSON object')
	return asyncio.run(run(args))
