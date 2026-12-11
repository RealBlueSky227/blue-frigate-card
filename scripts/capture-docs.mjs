import { chromium } from '@playwright/test';
import fs from 'node:fs';
import * as mdi from '@mdi/js';
fs.mkdirSync('docs/images',{recursive:true});
const browser=await chromium.launch();
try{
 const page=await browser.newPage({viewport:{width:760,height:1000},timezoneId:'UTC'});
 await page.goto('http://127.0.0.1:4177/browser/harness.html');
 await page.waitForFunction(()=>window.testMedia);
 await page.evaluate(async(icons)=>{
customElements.define('ha-icon',class extends HTMLElement { connectedCallback(){
const key='mdi'+(this.getAttribute('icon')||'mdi:motion-sensor').split(':')[1].split('-').map(v=>v[0].toUpperCase()+v.slice(1)).join('');
const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.style.cssText='display:block;width:24px;height:24px;fill:currentColor';
const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d',icons[key]||icons.mdiMotionSensor);svg.append(path);this.append(svg);
}});

  const card=document.createElement('blue-frigate-card');
  card.load=async()=>{};card.loadTimeline=async()=> 'ok';
  card.setConfig({cameras:[{
    name:'example', title:'Front porch', streams:{sd:{camera:'sample_sd'},hd:{camera:'sample_hd'}},
    talk:{stream_name:'sample_talk'},
    overlays:[{entity:'binary_sensor.sample_person',icon:'mdi:account',label:'Person'}],
  }]});
  card.hass={states:{'binary_sensor.sample_person':{state:'on'}},callWS:async()=>({}),callApi:async()=>({})};
  document.body.append(card);await card.updateComplete;
  card.mode='history';card.timestamp=1795000000;
  card.spans=[{id:'recording',kind:'recording',start:1794999000,end:1795000200},{id:'event',kind:'alert',start:1794999950,end:1795000030}];
  card.qualitySpans={hd:[{id:'hd',kind:'recording',start:1794999800,end:1795000200}]};
  const scene='/docs/images/demo-scene.jpg';
  const image=new Image();image.src=scene;await image.decode();
  const video=card.shadowRoot.querySelector('video');
  video.poster=scene;
  card.timelineThumbnails=new Map([['event',scene]]);
  await card.updateComplete;
 },mdi);
 await page.locator('blue-frigate-card').screenshot({path:'docs/images/overview.png'});
 await page.setViewportSize({width:390,height:844});
 await page.locator('blue-frigate-card').screenshot({path:'docs/images/mobile.png'});
 await page.setViewportSize({width:440,height:850});
 await page.evaluate(async () => {
   const stack = document.createElement('div');
   stack.style.cssText = 'display:grid;gap:12px;background:#111;padding:12px';
   stack.setAttribute('aria-label','Stacked camera cards');
   document.body.replaceChildren(stack);
   for (const {name, scene, talk} of [
     {name:'sample_porch', scene:'/docs/images/demo-scene.jpg', talk:{stream_name:'sample_talk'}},
     {name:'sample_driveway', scene:'/docs/images/demo-driveway.jpg'},
   ]) {
     const image = new Image();
     image.src = scene;
     await image.decode();
     const card = document.createElement('blue-frigate-card');
     card.style.width = '100%';
     card.load = async () => {};
     card.loadTimeline = async () => 'ok';
     card.setConfig({controls_collapsed:true, cameras:[{
       name, talk, streams:{sd:{camera:name+'_sd'},hd:{camera:name+'_hd'}},
     }]});
     stack.append(card);
     await card.updateComplete;
     card.shadowRoot.querySelector('video').poster = scene;
     card.connectionState(name).phase = 'healthy';
     card.requestUpdate();
     await card.updateComplete;
   }
 });
 await page.waitForFunction(() =>
   [...document.querySelectorAll('blue-frigate-card')].every(card => card.clientHeight > 200),
 );
 await page.getByLabel('Stacked camera cards').screenshot({path:'docs/images/stacked.png'});
 console.log('Captured actual card with a generated camera still; HA icon service and transport are not connected.');
}finally{await browser.close();}
