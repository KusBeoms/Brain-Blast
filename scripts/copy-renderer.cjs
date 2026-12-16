const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const source = path.resolve('src/renderer');
const target = path.resolve('dist/renderer');
const fonts = path.join(target,'fonts');
fs.mkdirSync(fonts,{recursive:true});
for (const entry of fs.readdirSync(source,{withFileTypes:true})) {
  const input=path.join(source,entry.name);
  if (entry.isDirectory()) {
    fs.cpSync(input,path.join(target,entry.name),{recursive:true});
  } else if (entry.name.endsWith('.ts')) {
    const output=ts.transpileModule(fs.readFileSync(input,'utf8'),{
      compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022,sourceMap:true},
      fileName:entry.name
    });
    const filename=entry.name.replace(/\.ts$/,'.js');
    fs.writeFileSync(path.join(target,filename),output.outputText);
    if (output.sourceMapText) fs.writeFileSync(path.join(target,filename+'.map'),output.sourceMapText);
  } else {
    fs.copyFileSync(input,path.join(target,entry.name));
  }
}
fs.copyFileSync(path.resolve('logo.png'),path.join(target,'assets','logo.png'));
const courseKit = path.resolve('dist/course-kit');
fs.mkdirSync(path.join(courseKit, 'schemas'), { recursive: true });
fs.copyFileSync(
  path.resolve('plans/기억폭탄_AI_과목_제작_요청문_예시.md'),
  path.join(courseKit, '과목_제작_요청문.md')
);
for (const name of ['manifest.schema.json', 'unit.schema.json']) {
  fs.copyFileSync(path.resolve('schemas', name), path.join(courseKit, 'schemas', name));
}
const styles=[];
for (const name of ['noto-sans-kr','space-grotesk','geist']) {
  const base=path.resolve('node_modules/@fontsource-variable',name);
  const css=fs.readFileSync(path.join(base,'index.css'),'utf8');
  for (const [,filename] of css.matchAll(/url\(\.\/files\/([^)]*)\)/g)) {
    fs.copyFileSync(path.join(base,'files',filename),path.join(fonts,filename));
  }
  for (const filename of ['LICENSE','OFL.txt']) {
    const license=path.join(base,filename);
    if (fs.existsSync(license)) fs.copyFileSync(license,path.join(fonts,`${name}-${filename}`));
  }
  styles.push(css.replaceAll('url(./files/','url(./'));
}
fs.writeFileSync(path.join(fonts,'index.css'),styles.join('\n'));
