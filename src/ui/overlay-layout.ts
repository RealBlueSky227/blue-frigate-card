import type {OverlayGroup, OverlayLayout, OverlayPosition} from "../types";

const groups: OverlayGroup[] = ["quality","detections","controls","status"];
const anchors = ["top-left","top-right","bottom-left","bottom-right"];
export function validateOverlayLayout(layout?: OverlayLayout): void {
  if(layout===undefined)return;
  const validate=(value:unknown,fullscreen=false)=>{
    if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("overlay_layout must contain positioning groups");
    for(const [key,position] of Object.entries(value)){
      if(key==="fullscreen"&&!fullscreen){validate(position,true);continue;}
      if(!groups.includes(key as OverlayGroup))throw new Error(`Unknown overlay group: ${key}`);
      if(!position||typeof position!=="object"||Array.isArray(position))throw new Error("Overlay position must be an object");
      for(const [option,setting] of Object.entries(position)){
        if(option==="anchor"){if(!anchors.includes(setting as string))throw new Error("Invalid overlay anchor");}
        else if(option==="x"||option==="y"||option==="background_opacity"){
          if(typeof setting!=="number"||!Number.isFinite(setting)||setting<0||setting>(option==="background_opacity"?1:500))
            throw new Error(`Invalid overlay ${option}`);
        }else throw new Error(`Unknown overlay position option: ${option}`);
      }
    }
  };
  validate(layout);
}
export function overlayStyle(group: OverlayGroup, layout?: OverlayLayout, fullscreen=false, talk=false): string {
  const defaults: Record<OverlayGroup, Required<OverlayPosition>> = {
    quality:{anchor:"top-right",x:12,y:38,background_opacity:.32},
    detections:{anchor:"top-left",x:12,y:fullscreen?68:12,background_opacity:.35},
    controls:{anchor:"bottom-right",x:14,y:14,background_opacity:.35},
    status:{anchor:"bottom-left",x:12,y:70,background_opacity:.48},
  };
  const p={...defaults[group],...layout?.[group],...(fullscreen?layout?.fullscreen?.[group]:undefined)};
  const [vertical,horizontal]=p.anchor.split("-");
  // Embedded cards already sit inside HA's safe area. Only the fullscreen
  // viewport reaches the device edges; applying env() twice crowds the image.
  const inset=(edge:string,pixels:number)=>fullscreen?`calc(env(safe-area-inset-${edge}, 0px) + ${pixels}px)`:`${pixels}px`;
  return `top:auto;right:auto;bottom:auto;left:auto;${vertical}:${inset(vertical,p.y)};${horizontal}:${inset(horizontal,p.x)};${group==="controls"?`${horizontal==="left"?"right":"left"}:${inset(horizontal==="left"?"right":"left",p.x)};`:""}--overlay-bg:rgb(15 18 22 / ${p.background_opacity})`;
}
