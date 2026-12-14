// Stamps the Windows icon and version info into Paper.exe with pure-JS resedit
// (electron-builder's own rcedit step needs Wine when cross-building from Linux).
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as ResEdit from 'resedit';

export default async function afterPack(ctx) {
  if (ctx.electronPlatformName !== 'win32') return;
  const exe = path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.exe`);
  const version = ctx.packager.appInfo.version;
  const exeObj = ResEdit.NtExecutable.from(readFileSync(exe), { ignoreCert: true });
  const r = ResEdit.NtExecutableResource.from(exeObj);
  const ico = ResEdit.Data.IconFile.from(readFileSync(path.join(ctx.packager.info.projectDir, 'build', 'icon.ico')));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(r.entries);
  const groupId = groups.length ? groups[0].id : 1;
  const lang = groups.length ? groups[0].lang : 1033;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(r.entries, groupId, lang, ico.icons.map((i) => i.data));
  const vi = ResEdit.Resource.VersionInfo.fromEntries(r.entries)[0] || ResEdit.Resource.VersionInfo.createEmpty();
  const [a, b, c] = version.split('.').map(Number);
  vi.setFileVersion(a, b, c, 0, 1033); vi.setProductVersion(a, b, c, 0, 1033);
  vi.setStringValues({ lang: 1033, codepage: 1200 }, { FileDescription: 'Paper', ProductName: 'Paper', CompanyName: 'Paper', OriginalFilename: 'Paper.exe', LegalCopyright: 'Paper', FileVersion: version, ProductVersion: version });
  vi.outputToResourceEntries(r.entries);
  r.outputResource(exeObj);
  writeFileSync(exe, Buffer.from(exeObj.generate()));
  console.log('  • stamped icon and version', version, 'into', path.basename(exe));
}
