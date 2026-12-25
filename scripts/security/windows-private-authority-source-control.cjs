'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { spawnSync } = childProcess;
const sourceRoot = path.resolve(process.argv[2] || path.join(__dirname, '../..'));
// Temp folders and other drives often let other accounts replace what is in them; the home folder does not.
const fixtureBase = path.resolve(process.argv[3] || require('node:os').homedir());
if (process.platform !== 'win32') { console.log('Only Windows has these permissions, so there is nothing to check here.'); process.exit(0); }
const Module = require('node:module');
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function(name,...args) { return Reflect.apply(originalResolve,this,[name.startsWith('@/')?path.join(sourceRoot,'src',name.slice(2)):name,...args]); };
const ts = require(path.join(sourceRoot, 'node_modules/typescript'));
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, filename);
const authorityModule = path.join(sourceRoot, 'src/backend/services/security/windowsPrivateAuthority.ts');
const { windowsPrivateAuthorityStampAsync: windowsPrivateAuthorityStamp } = require(authorityModule);
const { readPrivateApprovalAsync: readPrivateApproval } = require(path.join(sourceRoot, 'src/backend/services/security/trustedHostMcp.ts'));
const directory = path.resolve(fs.mkdtempSync(path.join(fixtureBase, 'FLUJO-windows-authority-')));
const filename = path.join(directory, 'synthetic-owner-Müller-日本.json');
process.env.FLUJO_DATA_DIR=path.join(directory,'data');
delete process.env.FLUJO_PARENT_DATA_DIR;
const executable = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
/** The same inspection by a new helper that writes as on a Windows whose system language uses this code page. */
async function stampInCodePage(codePage, file) {
  const originalSpawn = childProcess.spawn;
  childProcess.spawn = (command, args, options) => originalSpawn(command, [...args.slice(0, -1),
    `$codePageOut = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.Encoding]::GetEncoding(${codePage})); $codePageOut.AutoFlush = $true; [Console]::SetOut($codePageOut)\n${args.at(-1)}`], options);
  const loaded = require.cache[authorityModule];
  delete require.cache[authorityModule];
  try { return await require(authorityModule).windowsPrivateAuthorityStampAsync(file); }
  finally { childProcess.spawn = originalSpawn; require.cache[authorityModule] = loaded; }
}
function configure(mode) {
  const script = String.raw`
  $env:PSModulePath = "$PSHOME\Modules"
  $ErrorActionPreference='Stop'
  $request=[Console]::In.ReadToEnd()|ConvertFrom-Json
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
  if ($request.mode -eq 'private') {
    $acl=[IO.DirectoryInfo]::new([string]$request.directory).GetAccessControl()
    $acl.SetAccessRuleProtection($true,$false)
    foreach($existing in @($acl.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier]))) { $acl.RemoveAccessRuleSpecific($existing) }
    foreach ($principal in @($sid.Value,'S-1-5-18','S-1-5-32-544')) {
      $rule=[Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($principal),'FullControl','ContainerInherit,ObjectInherit','None','Allow')
      $acl.AddAccessRule($rule)
    }
    [IO.DirectoryInfo]::new([string]$request.directory).SetAccessControl($acl)
  } else {
    $target=if($request.mode -eq 'foreign-parent'){[IO.DirectoryInfo]::new([string]$request.directory)}else{[IO.FileInfo]::new([string]$request.filename)}
    $acl=$target.GetAccessControl()
    $rights=if($request.mode -eq 'foreign-parent'){'Delete'}else{'ReadData'}
    $rule=[Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-5-32-545'),$rights,'Allow')
    $acl.AddAccessRule($rule)
    $target.SetAccessControl($acl)
  }`;
  const result=spawnSync(executable,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{
    input:JSON.stringify({directory,filename,mode}).replace(/[^\x20-\x7e]/g,unit=>`\\u${unit.charCodeAt(0).toString(16).padStart(4,'0')}`),encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:65536,
  });
  assert.equal(result.status,0,result.stderr);
}
(async () => { try {
  fs.writeFileSync(filename,'{"ownerId":"synthetic-only"}',{mode:0o600});
  configure('foreign-file');
  await assert.rejects(windowsPrivateAuthorityStamp(filename));
  await assert.rejects(readPrivateApproval(filename));
  configure('private');
  fs.unlinkSync(filename);fs.writeFileSync(filename,'{"ownerId":"synthetic-only"}');
  const stamp=await windowsPrivateAuthorityStamp(filename);
  assert.match(stamp,/^[a-f0-9]{64}$/);
  assert.equal(await windowsPrivateAuthorityStamp(filename),stamp);
  assert.deepEqual(await readPrivateApproval(filename),{ownerId:'synthetic-only'});
  // In code page 950 the second byte of U+8A31, and in 932 the one of U+30BD, is a backslash.
  const eastAsian=path.join(directory,'synthetic-owner-\u8a31-\u30bd.json');
  fs.writeFileSync(eastAsian,'{"ownerId":"synthetic-only"}');
  const eastAsianStamp=await windowsPrivateAuthorityStamp(eastAsian);
  for(const codePage of [437,932,950])assert.equal(await stampInCodePage(codePage,eastAsian),eastAsianStamp,`code page ${codePage}`);
  configure('foreign-file');
  await assert.rejects(windowsPrivateAuthorityStamp(filename));
  // Recreate only the owned file to restore inherited private fixture rules.
  fs.unlinkSync(filename);fs.writeFileSync(filename,'{"ownerId":"synthetic-only"}');
  assert.match(await windowsPrivateAuthorityStamp(filename),/^[a-f0-9]{64}$/);
  configure('foreign-parent');
  await assert.rejects(windowsPrivateAuthorityStamp(filename));
  configure('private');
  assert.match(await windowsPrivateAuthorityStamp(filename),/^[a-f0-9]{64}$/);
  // One helper serves many checks at once, and each one still sees the DACL as it is now.
  assert.deepEqual(new Set(await Promise.all(Array.from({length:50},()=>windowsPrivateAuthorityStamp(filename)))).size,1);
  configure('foreign-parent');
  await Promise.all(Array.from({length:50},()=>assert.rejects(windowsPrivateAuthorityStamp(filename),{nativeFailure:'refused'})));
  configure('private');
  // Change the DACL during the reader's actual descriptor read.
  const originalOpen=fs.promises.open;
  let changed=false;
  fs.promises.open=async function(...args){
    const handle=await Reflect.apply(originalOpen,fs.promises,args);
    if(path.resolve(String(args[0]))!==filename)return handle;
    const read=handle.read.bind(handle);
    handle.read=async(...readArgs)=>{const result=await read(...readArgs);if(!changed&&result.bytesRead>0){changed=true;configure('foreign-file');}return result;};
    return handle;
  };
  try{await assert.rejects(readPrivateApproval(filename));assert.equal(changed,true);}finally{fs.promises.open=originalOpen;}
  console.log(JSON.stringify({sourceControl:'windows-private-authority',nativeSidDaclInspection:true,foreignReadableAclRefused:true,ownedPrivateAclAccepted:true,stableAclStamp:true,foreignReadDenied:true,parentRenameAuthorityDenied:true,actualPrivateReaderIntegrated:true,daclChangeDuringActualReadRefused:true,namesInEveryCodePage:true,scope:'Source runtime reader; not installed artifact or whole suite qualification'}));
} finally {
  if(path.dirname(directory)!==fixtureBase||!/^FLUJO-windows-authority-[A-Za-z0-9]+$/.test(path.basename(directory))||fs.lstatSync(directory).isSymbolicLink())throw Error('Unsafe owned cleanup');
  fs.rmSync(directory,{recursive:true,force:true});
} })().catch(error=>{console.error(error);process.exitCode=1;});
