# Build and release from Main

## Cross-platform gate

Keep a single Main and two extension archives. On a fresh extraction run the Windows checks below and the Unix tests in TESTING.md. Distinguish fixture coverage from real browser and host checks. Do not ship generated runtime/unix wrappers, local registrations or keys.

## Choose exactly one release path before building

Use Windows PowerShell from a fresh Main extraction. Keep original, Main, reference, Verify and dist as sibling directories. The original directory contains the pre-refresh ZIP if available. The reference directory receives the newly packaged candidate. Verify is a separate extraction of the candidate's inner Main ZIP. The dist directory receives only the test rebuild. The portable dependencies are included. Use new output directories for each run.

### A. Documentation or tooling refresh with unchanged application code

In Main, preserve the shipped binary. **Never run build.ps1 in this directory for path A.** Check the unchanged EXE against the trusted baseline and package directly.

~~~powershell
$ErrorActionPreference = 'Stop'
.\python\python.exe -B -X utf8 .\dev\package.py ..\reference
if ($LASTEXITCODE) { throw 'Package failed' }
~~~

Skip B. Continue with C. For a JavaScript-only update like 1.1.6 run TESTING.md first, update Main and preserve unchanged extension versions, then use this same packaging command and C.

### B. Intentional native source update

Only when changing NativeHost.cs, build the new release binary in a disposable source Main. Complete the maintenance checklist for a new version and substitute the actual version in all examples. Do not run this path for the 1.1.6 installer update.

~~~powershell
$ErrorActionPreference = 'Stop'
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\dev\build.ps1
if ($LASTEXITCODE) { throw 'Native build failed' }
.\test.cmd
if ($LASTEXITCODE) { throw 'Node tests failed' }
.\python\python.exe -B -X utf8 .\dev\isolation.py .
if ($LASTEXITCODE) { throw 'Isolation failed' }
.\python\python.exe -B -X utf8 .\dev\package.py ..\reference
if ($LASTEXITCODE) { throw 'Package failed' }
~~~

### C. Verify only, after A or B

Save the SHA-256 printed by package.py outside the archive. Extract the candidate's inner Main ZIP into Verify. Open PowerShell in Verify beside its package.json. The following commands intentionally overwrite only the Verify copy of the EXE. Never distribute dist as the documentation refresh.

~~~powershell
$ErrorActionPreference = 'Stop'
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\dev\build.ps1
if ($LASTEXITCODE) { throw 'Build failed' }
.\test.cmd
if ($LASTEXITCODE) { throw 'Node tests failed' }
.\python\python.exe -B -X utf8 .\dev\isolation.py .
if ($LASTEXITCODE) { throw 'Isolation failed' }
.\python\python.exe -B -X utf8 .\dev\package.py ..\dist
if ($LASTEXITCODE) { throw 'Package failed' }
Get-FileHash ..\dist\Browser-DJY-1.1.6.zip -Algorithm SHA256
~~~

Use a new output directory outside Main for another run. The script refuses an existing ZIP. It checks mirrors, extension identities, package lock versions, inventory paths and archive CRCs. Each extension has manifest.json at its root. The outer ZIP contains Main, Chrome-Extension, Edge-Extension and INSTALL.md. Extension filenames identify the distribution. Each manifest reports its own bridge version.

## Maintenance checklist

1. Keep dev/release-files.txt in UTF-8 with one reviewed Main-relative path per line and forward slashes. Add intended new files explicitly and remove obsolete entries. Unlisted files are omitted. Review the contents of listed files too. The inventory cannot detect secrets pasted into source. Never add profiles, runtime identity, diagnostics, state, backups or local registration. Preserve licenses.
2. For a new Main version update package.json, package-lock.json including packages[""], adapter package metadata, installer descriptions, docs, skill templates, smoke metadata and version assertions in test/standalone.test.js and test/adapters.test.js. Review product version references individually. Adjust the final hash command. Leave upstream dependency versions alone.
3. For Main-only changes keep a compatible bridge version and protocol 10. If a worker or extension changes, update its manifest version and INSTALL.txt, both worker fixtures as appropriate, dev/isolation.py hello expectations and CHANGELOG.md. Preserve manifest keys, origins.json and browser-specific browser.js values. Verify both browser packages separately. bridgeVersion is diagnostic metadata. Check compatibility before rollout.
4. For incompatible wire changes coordinate the NativeHost.cs protocol check, named pipe prefix in src/link.js, worker hello and test fixtures. Document minimum supported bridges, migration and rollback. Do not silently change ownership semantics.
5. Run the commands above. Extract the result to a different short path, check the four outer entries, repeat both tests and verify the new Main can package itself. Perform TESTING.md live checks before claiming a verified deployment. Include explicit untested cases in the handoff.
6. Keep the last known-good total ZIP and hash. Deliver only the requested total ZIP. Publishing, registration and browser reload are separate from packaging. For authorized rollback release owned tabs, restore the previous Main and matching extensions, rerun the previous registration and skill setup, reload affected bridges and confirm launcher versions. Never ship or copy user session state into the rollback package.

## Compare two builds of the same distribution

Never reuse an old EXE with changed NativeHost.cs. Compiler output and ZIP timestamps can differ across builds.

For the mandatory rebuild comparison run these commands from Verify after C. Use the candidate hash recorded in A or B, never the pre-refresh ZIP hash.

~~~powershell
$expectedCandidate = Read-Host 'Enter the recorded candidate SHA-256 from package.py'
if ((Get-FileHash ..\reference\Browser-DJY-1.1.6.zip -ErrorAction Stop).Hash -ne $expectedCandidate) { throw 'Wrong candidate ZIP' }
.\python\python.exe -B -X utf8 .\dev\compare.py ..\reference\Browser-DJY-1.1.6.zip ..\dist\Browser-DJY-1.1.6.zip --rebuilt-host
if ($LASTEXITCODE) { throw 'Unexpected content change' }
~~~

The comparator checks archive names, duplicate entries, identical inner and outer install guides and every uncompressed file path and SHA-256. ZIP timestamps, ordering and compression may differ. Omit --rebuilt-host for a strict repack with no compilation. With the flag only Main/DJY.Host.exe may differ. Review both printed hashes and require a successful isolation run on that rebuilt executable. The flag does not establish binary equivalence. Never use it to approve an unexplained executable change. For a documentation refresh against a previous archive, use strict mode, expect a nonzero result and review every listed change against the intended documentation and developer-tool paths. Reject any application or extension change.

## Authorized delivery and rollback

The destination directory, access rights and approved baseline hash are external deployment inputs. Personal cloud paths do not belong in this package. If these inputs are missing, deliver locally and report the missing input.

1. Check the candidate ZIP hash and the existing destination ZIP hash against the approved values. Stop if the destination changed. Retain older version numbers.
2. Copy the existing total ZIP to a private backup outside the sync directory named Browser-DJY-<version>-before-<UTC timestamp>.zip. Verify its SHA-256. Never overwrite an existing backup.
3. Stage the candidate in the destination directory under a unique temporary name. Verify its hash and recheck the destination. Replace the designated total ZIP using a same-volume file replacement supported by that filesystem. Do not unpack the distribution there.
4. Read the delivered ZIP back and compare its SHA-256 with the candidate. On failure preserve the evidence, check for concurrent changes and restore the verified backup only when safe. Verify the restored hash. Clean up only the temporary files from this operation. Local verification cannot prove remote synchronization.
