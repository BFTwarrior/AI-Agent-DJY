import asyncio

import pytest
from mcp import types

from browser_use.djy import Bridge


class Session:
	async def call_tool(self, name, arguments=None, **kwargs):
		if name == 'browser_link_list':
			tabs = [
				{'browser': browser, 'connectionId': key, 'ready': key != 'busy'}
				for browser, key in [('edge', 'busy'), ('chrome', 'other'), ('edge', 'ok'), ('edge', 'slow')]
			]
			return types.CallToolResult(content=[], structured_content={'tabs': tabs})
		assert name == 'browser_link_action'
		assert arguments['input'] == {'action': 'wait', 'durationMs': 200}
		if arguments['connectionId'] == 'slow':
			raise TimeoutError
		assert arguments['connectionId'] == 'ok'
		return types.CallToolResult(content=[], structured_content={'action': 'wait', 'elapsedMs': 202})


def test_busy_and_slow_tabs_do_not_hide_healthy_tabs():
	bridge = Bridge(Session(), [])
	result = asyncio.run(bridge.probe('edge'))
	assert [tab['status'] for tab in result['tabs']] == ['busy', 'ok', 'timeout']
	assert not result['ok']


def test_reject_unregistered_browser_tools():
	bridge = Bridge(Session(), [])
	with pytest.raises(ValueError):
		asyncio.run(bridge.call('browser_start', {}))


def test_expected_two_rejects_one_healthy_tab():
	class Chrome:
		async def call_tool(self, name, arguments=None, **kwargs):
			if name == 'browser_link_list':
				data = {'tabs': [{'browser': 'chrome', 'connectionId': 'one', 'ready': True}]}
			else:
				data = {'action': 'wait', 'elapsedMs': 201}
			return types.CallToolResult(content=[], structured_content=data)

	bridge = Bridge(Chrome(), [])
	assert asyncio.run(bridge.probe('chrome', 1))['ok']
	assert not asyncio.run(bridge.probe('chrome', 2))['ok']
	assert not asyncio.run(bridge.probe('edge'))['ok']


def test_mcp_marks_partial_result_as_error():
	result = asyncio.run(Bridge(Session(), []).call('browser_link_probe', {'expected': 2}))
	assert result.is_error
	assert result.structured_content['tabs'][1]['status'] == 'ok'


def test_json_lines_recovers_after_bad_input(monkeypatch, capsys):
	import io
	import json

	from browser_use.djy import json_lines

	monkeypatch.setattr('sys.stdin', io.StringIO('bad\n{"command":"link_probe"}\n'))
	assert asyncio.run(json_lines(Bridge(Session(), []))) == 1
	first, second = map(json.loads, capsys.readouterr().out.splitlines())
	assert first['error'] == 'invalid_json'
	assert second['result']['tabs'][1]['status'] == 'ok'


def test_occupied_tabs_are_never_probed():
	class Occupied:
		async def call_tool(self, name, **kwargs):
			assert name == 'browser_link_list'
			tab = {'browser': 'edge', 'ownership': 'occupied', 'ready': False}
			return types.CallToolResult(content=[], structured_content={'tabs': [tab]})

	result = asyncio.run(Bridge(Occupied(), []).probe('edge'))
	assert result['tabs'][0]['status'] == 'occupied'
	assert not result['ok']


def test_session_continuity_and_separation(monkeypatch, tmp_path):
	pytest.importorskip('win32crypt')
	from browser_use.djy import session_token

	for key in ('DJY_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'ZCODE_SESSION_ID', 'CLAUDE_CODE_SESSION_ID'):
		monkeypatch.delenv(key, raising=False)
	assert session_token(tmp_path) != session_token(tmp_path)
	monkeypatch.setenv('CODEX_THREAD_ID', 'one')
	first = session_token(tmp_path)
	assert first == session_token(tmp_path)
	assert len(first) == 64
	monkeypatch.setenv('CODEX_THREAD_ID', 'two')
	assert first != session_token(tmp_path)


def test_anonymous_cli_rejects_before_acquiring(monkeypatch, capsys):
	import io
	import json

	from browser_use.djy import json_lines

	monkeypatch.setattr('sys.stdin', io.StringIO('{"command":"link_acquire"}\n'))
	assert asyncio.run(json_lines(Bridge(Session(), []), stable=False)) == 1
	assert 'session_required' in json.loads(capsys.readouterr().out)['error']


def test_host_session_precedence(monkeypatch):
	from browser_use.djy import conversation_id

	for name in ('DJY_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID'):
		monkeypatch.delenv(name, raising=False)
	monkeypatch.setenv('ZCODE_SESSION_ID', 'one')
	assert conversation_id() == 'one'
	monkeypatch.setenv('DJY_SESSION_ID', 'two')
	assert conversation_id() == 'two'


def test_private_session_files_are_stable_and_per_conversation(tmp_path):
	from concurrent.futures import ThreadPoolExecutor

	from browser_use.djy import file_session

	path = tmp_path / 'a.session'
	with ThreadPoolExecutor(max_workers=4) as pool:
		ids = list(pool.map(file_session, [path] * 8))
	assert len(set(ids)) == 1
	assert ids[0] != file_session(tmp_path / 'b.session')
	path.write_text('invalid')
	with pytest.raises(ValueError, match='invalid_session_file'):
		file_session(path)
	assert path.read_text() == 'invalid'
