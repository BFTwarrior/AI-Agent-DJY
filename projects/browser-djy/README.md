# Browser-DJY 1.1.6

Browser-DJY provides visible-pointer browser control for Windows, Linux and macOS agents. This Main package includes the CLI, stdio MCP, native host, portable runtimes, two embedded adapters, extension sources and regression fixtures.

The product name is **Browser-DJY**; technical namespaces use **DJY** / **djy**. The Native Messaging host is `com.djy.bridge`, Unix state lives in `~/.djy`, and environment variables use the `DJY_` prefix. The Edge and Chrome manifest signing keys are unchanged, so the extension IDs stay stable.

Binary release archives are delivered through GitHub Releases rather than committed to Git. The repository keeps the auditable source tree.

| Goal | Read first |
| --- | --- |
| Install or update | [Installation](INSTALL.md) and [changes](CHANGELOG.md) |
| Continue development without chat history | [Agent entry](AGENTS.md) and [handoff](dev/HANDOFF.md) |
| Trace a command | [Architecture](ARCHITECTURE.md) and [protocol](PROTOCOL.md) |
| Modify and verify | [Development](DEVELOPMENT.md) and [testing](TESTING.md) |
| Diagnose failures | [Troubleshooting](TROUBLESHOOTING.md) |
| Build another bundle | [Release guide](RELEASE.md) |

For an existing Edge or Chrome profile use the matching extension with the Main runtime. For an embedded browser follow [Codex](dev/codex/SKILL.md) or [ZCode](dev/zcode/SKILL.md) inside its host. See INSTALL.md for licensing and scope.

## Background control in 1.1.6

Edge and Chrome extensions and dedicated slots target an existing page without bringing it forward. Use the same commands and identifiers. Focus emulation may trigger page focus handlers. Frozen, discarded or suspended renderers and native dialogs may prevent input or fresh frames. Check results before retrying. Never open a duplicate or restore a window as an automatic fallback. Use short sequences without intermediate captures and release the lease when done. Embedded hosts manage their own windows.
