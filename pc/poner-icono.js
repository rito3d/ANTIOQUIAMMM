// Se usa al crear el .exe (electron-builder, afterPack): pone el icono y el nombre al programa
// sin necesitar Windows ni wine.
const fs = require('fs');
const path = require('path');
module.exports = async function (ctx) {
  if (ctx.electronPlatformName !== 'win32') return;
  const ResEdit = await import('resedit');
  const PE = await import('pe-library');
  const R = ResEdit.default || ResEdit, P = PE.default || PE;
  const exe = path.join(ctx.appOutDir, ctx.packager.appInfo.productFilename + '.exe');
  const ejecutable = P.NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true });
  const res = P.NtExecutableResource.from(ejecutable);
  const ico = R.Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'icono.ico')));
  const grupos = R.Resource.IconGroupEntry.fromEntries(res.entries);
  const id = grupos.length ? grupos[0].id : 1, lang = grupos.length ? grupos[0].lang : 1033;
  R.Resource.IconGroupEntry.replaceIconsForResource(res.entries, id, lang, ico.icons.map(i => i.data));
  const vi = R.Resource.VersionInfo.fromEntries(res.entries)[0];
  if (vi) {
    const v = ctx.packager.appInfo.version.split('.').map(Number);
    vi.setFileVersion(v[0], v[1], v[2], 0); vi.setProductVersion(v[0], v[1], v[2], 0);
    vi.setStringValues({ lang: 1033, codepage: 1200 }, {
      ProductName: 'Alabanzas MMM', FileDescription: 'Alabanzas MMM', CompanyName: 'Iglesia MMM Antioquía',
      OriginalFilename: 'Alabanzas MMM.exe', InternalName: 'Alabanzas MMM', LegalCopyright: ''
    });
    vi.outputToResourceEntries(res.entries);
  }
  res.outputResource(ejecutable);
  fs.writeFileSync(exe, Buffer.from(ejecutable.generate()));
  console.log('  • icono y nombre puestos en', path.basename(exe));
};
