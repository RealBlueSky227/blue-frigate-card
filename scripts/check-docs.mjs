import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import YAML from 'yaml';
const walk = dir => fs.readdirSync(dir,{withFileTypes:true}).flatMap(e => e.isDirectory()?walk(path.join(dir,e.name)):[path.join(dir,e.name)]);
const files=['README.md','CONTRIBUTING.md','SECURITY.md','CHANGELOG.md','THIRD_PARTY_NOTICES.md',...walk('docs').filter(f=>f.endsWith('.md'))];
const source=ts.createSourceFile('types.ts',fs.readFileSync('src/types.ts','utf8'),ts.ScriptTarget.Latest,true);
const types=new Map(source.statements.filter(ts.isInterfaceDeclaration).map(n=>[n.name.text,new Set(n.members.map(m=>m.name?.getText(source)))]));
const check=(value,type)=>{if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Expected '+type);for(const key of Object.keys(value))if(!types.get(type).has(key))throw Error('Unknown '+type+' option '+key);};
let examples=0;
for(const file of files){
 const text=fs.readFileSync(file,'utf8');
 for(const m of text.matchAll(/\]\(([^)]+)\)/g)){const link=m[1].split('#')[0];if(!link||/^(https?:|mailto:)/.test(link))continue;if(!fs.existsSync(path.resolve(path.dirname(file),link)))throw Error(file+': missing '+link);}
 for(const m of text.matchAll(/```yaml\n([\s\S]*?)```/g)){
  const value=YAML.parse(m[1]);examples++;
  if(value?.blue_frigate_preview===null)continue;
  const cards = value?.type === 'vertical-stack' ? value.cards : [value];
  if (!Array.isArray(cards) || !cards.length) throw Error(file+': invalid card stack');
  for (const card of cards) {
    check(card,'CardConfig');if(card.type!=='custom:blue-frigate-card'||!card.cameras?.length)throw Error(file+': invalid card');
    if(card.initial_zoom&&!['5','15','60','360','1440'].includes(String(card.initial_zoom)))throw Error('Invalid zoom');
    for(const camera of card.cameras){if(camera.default_quality!==undefined&&!['sd','hd'].includes(camera.default_quality))throw Error('Invalid default_quality');if(camera.streams){for(const quality of ['sd','hd']){check(camera.streams[quality],'CameraStream');if(!camera.streams[quality].camera)throw Error('Missing recording camera');}}check(camera,'CameraConfig');if(!camera.name)throw Error('Missing camera name');if(camera.talk){check(camera.talk,'TalkConfig');if(!camera.talk.stream_name)throw Error('Missing talk stream');}for(const overlay of camera.overlays??[]){check(overlay,'CameraOverlay');if(!overlay.entity)throw Error('Missing overlay entity');}}
  }
 }
}
const pkg=JSON.parse(fs.readFileSync('package.json')),manifest=JSON.parse(fs.readFileSync('home-assistant/custom_components/blue_frigate_preview/manifest.json'));
if(pkg.version!==manifest.version)throw Error('Versions differ; document intentional independent releases before changing this check');
if(pkg.license!=='MIT'||!fs.existsSync('LICENSE'))throw Error('License mismatch');
console.log('Validated '+files.length+' documents and '+examples+' YAML examples against TypeScript option names.');
