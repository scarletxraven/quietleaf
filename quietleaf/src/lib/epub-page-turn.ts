export type EpubTurnDirection='next'|'prev';

export type EpubPageReference={
 view:any;
 page:number;
 delta:number;
 width:number;
 height:number;
};

export type EpubTurnSurface={
 overlay:HTMLDivElement;
 cancelAnimation:()=>void;
 setProgress:(progress:number,tilt?:number)=>void;
 destroy:()=>void;
};

export function findEpubPage(rendition:any,sectionIndex:number,page:number):EpubPageReference|null{
 const manager=rendition?.manager;
 const container=manager?.container as HTMLElement|undefined;
 const delta=manager?.layout?.delta;
 if(!manager||!container||typeof delta!=='number'||delta<=0)return null;
 const views=(manager.views?.all?.()||[]) as any[];
 const view=views.find(item=>item.section?.index===sectionIndex&&item.iframe?.contentDocument?.documentElement);
 if(!view)return null;
 return {
  view,
  page:Math.max(1,page),
  delta,
  width:container.clientWidth||delta,
  height:container.clientHeight||manager.layout.height||1
 };
}

function createPageWindow(source:EpubPageReference|null,className:string,width:number,height:number,parent:HTMLElement,mirror=false){
 const wrapper=document.createElement('div');
 wrapper.className=`epub-turn-page ${className}`;
 wrapper.style.width=`${width}px`;
 wrapper.style.height=`${height}px`;
 wrapper.style.overflow='hidden';
 if(mirror)wrapper.style.transform='scaleX(-1)';
 parent.appendChild(wrapper);
 if(!source)return Promise.resolve(wrapper);
 const sourceDocument=source.view.iframe.contentDocument as Document|null;
 const documentElement=sourceDocument?.documentElement;
 if(!sourceDocument||!documentElement)return Promise.resolve(wrapper);
 const frame=document.createElement('iframe');
 frame.setAttribute('sandbox','allow-same-origin');
 frame.setAttribute('title','');
 frame.setAttribute('aria-hidden','true');
 frame.setAttribute('scrolling','no');
 frame.style.position='absolute';
 frame.style.left=`-${(source.page-1)*source.delta}px`;
 frame.style.top='0';
 frame.style.width=`${source.view.iframe.getBoundingClientRect().width}px`;
 frame.style.height=`${height}px`;
 frame.style.border='0';
 frame.style.pointerEvents='none';
 const loaded=new Promise<void>((resolve,reject)=>{
  const finish=()=>{frame.removeEventListener('load',onLoad);frame.removeEventListener('error',onError)};
  const onLoad=()=>{finish();resolve()};
  const onError=()=>{finish();reject(new Error('The EPUB page preview could not be loaded.'))};
  frame.addEventListener('load',onLoad,{once:true});
  frame.addEventListener('error',onError,{once:true});
 });
 const previewDocument=new DOMParser().parseFromString(documentElement.outerHTML,'text/html');
 previewDocument.querySelectorAll('script').forEach(script=>script.remove());
 const sourceStyles=[...sourceDocument.querySelectorAll('style')];
 const previewStyles=[...previewDocument.querySelectorAll('style')];
 sourceStyles.forEach((sourceStyle,index)=>{
  const previewStyle=previewStyles[index];
  if(!previewStyle)return;
  const sheet=sourceStyle.sheet;
  if(!sheet)return;
  previewStyle.textContent=[...sheet.cssRules].map(rule=>rule.cssText).join('\n');
 });
 frame.srcdoc=`<!doctype html>${previewDocument.documentElement.outerHTML}`;
 wrapper.appendChild(frame);
 return loaded.then(()=>wrapper);
}

type Point={x:number;y:number};

function constrain(point:Point,width:number,height:number){
 const topLeftDistance=Math.hypot(point.x,point.y);
 const topLeftLimit=Math.hypot(width,height);
 if(topLeftDistance>topLeftLimit)point={
  x:point.x*topLeftLimit/topLeftDistance,
  y:point.y*topLeftLimit/topLeftDistance
 };
 const dx=point.x-width;
 const dy=point.y-height;
 const bottomRightDistance=Math.hypot(dx,dy);
 if(bottomRightDistance>width)point={
  x:width+dx*width/bottomRightDistance,
  y:height+dy*width/bottomRightDistance
 };
 if(point.y>height)point={x:point.x,y:height};
 return point;
}

function cornerAt(progress:number,dy:number,width:number,height:number){
 const sine=Math.sin(Math.PI*progress);
 return constrain({
  x:width*(1-2*progress),
  y:height-.17*width*sine+dy*sine
 },width,height);
}

function clipPolygon(polygon:Point[],direction:Point,middle:Point,keep:1|-1){
 const result:Point[]=[];
 for(let index=0;index<polygon.length;index++){
  const a=polygon[index];
  const b=polygon[(index+1)%polygon.length];
  const sideA=((a.x-middle.x)*direction.x+(a.y-middle.y)*direction.y)*keep;
  const sideB=((b.x-middle.x)*direction.x+(b.y-middle.y)*direction.y)*keep;
  if(sideA>=0)result.push(a);
  if((sideA>=0)!==(sideB>=0)){
   const ratio=sideA/(sideA-sideB);
   result.push({
    x:a.x+(b.x-a.x)*ratio,
    y:a.y+(b.y-a.y)*ratio
   });
  }
 }
 return result;
}

function polygonCss(polygon:Point[]){
 if(polygon.length<3)return 'polygon(0 0,0 0,0 0)';
 return `polygon(${polygon.map(point=>`${point.x.toFixed(1)}px ${point.y.toFixed(1)}px`).join(',')})`;
}

export async function createEpubTurnSurface(
 host:HTMLElement,
 mount:HTMLElement,
 from:EpubPageReference,
 to:EpubPageReference|null,
 direction:EpubTurnDirection
):Promise<EpubTurnSurface>{
 const container=host.querySelector<HTMLElement>('.epub-container');
 if(!container)throw new Error('The EPUB page viewport is not ready.');
 const width=container.clientWidth||from.width;
 const height=container.clientHeight||from.height;
 // Mirror the fold for backward turns, then mirror each page back to keep text upright.
 const reverse=direction==='prev';
 const overlay=document.createElement('div');
 overlay.className=`epub-turn-overlay${reverse?' epub-turn-reverse':''}`;
 const rect=container.getBoundingClientRect();
 const hostRect=host.getBoundingClientRect();
 overlay.style.left=`${rect.left-hostRect.left}px`;
 overlay.style.top=`${rect.top-hostRect.top}px`;
 overlay.style.width=`${width}px`;
 overlay.style.height=`${height}px`;

 const under=document.createElement('div');
 under.className='epub-turn-surface-layer epub-turn-under';
 const underShadow=document.createElement('div');
 underShadow.className='epub-turn-shadow epub-turn-under-shadow';
 underShadow.style.width='110px';
 underShadow.style.height=`${2*(width+height)}px`;
 under.append(underShadow);

 const front=document.createElement('div');
 front.className='epub-turn-surface-layer epub-turn-front';
 const frontClip=document.createElement('div');
 frontClip.className='epub-turn-surface-layer epub-turn-front-clip';
 front.append(frontClip);
 const frontShade=document.createElement('div');
 frontShade.className='epub-turn-shadow epub-turn-front-shade';
 frontShade.style.width='90px';
 frontShade.style.height=`${2*(width+height)}px`;
 front.append(frontShade);

 const shadow=document.createElement('div');
 shadow.className='epub-turn-fold-shadow';
 shadow.style.left=`${-width}px`;
 shadow.style.top=`${-height/2}px`;
 shadow.style.width=`${3*width}px`;
 shadow.style.height=`${2*height}px`;

 const flap=document.createElement('div');
 flap.className='epub-turn-flap';
 const ghost=document.createElement('div');
 ghost.className='epub-turn-ghost';
 flap.append(ghost);
 const roll=document.createElement('div');
 roll.className='epub-turn-shadow epub-turn-roll';
 roll.style.width='130px';
 roll.style.height=`${2*(width+height)}px`;
 flap.append(roll);

 overlay.append(under,front,shadow,flap);
 mount.appendChild(overlay);
 overlay.style.visibility='hidden';
 try{
  await Promise.all([
   createPageWindow(to,'epub-turn-under-page',width,height,under,reverse),
   createPageWindow(from,'epub-turn-front-page',width,height,frontClip,reverse),
   createPageWindow(from,'epub-turn-ghost-page',width,height,ghost,reverse)
  ]);
 }catch(error){
  overlay.remove();
  throw error;
 }
 overlay.style.visibility='visible';

 let destroyed=false;
 let cancelAnimation=()=>{};
 const diagonal=2*(width+height);
 const renderFold=(progress:number,dy=0)=>{
  if(destroyed)return;
  const corner=cornerAt(Math.max(0,Math.min(1,progress)),dy,width,height);
  const fixedCorner={x:width,y:height};
  const vx=fixedCorner.x-corner.x;
  const vy=fixedCorner.y-corner.y;
  const length=Math.hypot(vx,vy);
  if(length<1.5){
   front.style.clipPath='none';
   flap.style.display='none';
   shadow.style.display='none';
   frontShade.style.display='none';
   underShadow.style.display='none';
   return;
  }
  flap.style.display='';
  shadow.style.display='';
  frontShade.style.display='';
  underShadow.style.display='';
  const directionVector={x:vx/length,y:vy/length};
  const middle={x:(fixedCorner.x+corner.x)/2,y:(fixedCorner.y+corner.y)/2};
  const rectangle:Point[]=[
   {x:0,y:0},
   {x:width,y:0},
   {x:width,y:height},
   {x:0,y:height}
  ];
  const frontPolygon=clipPolygon(rectangle,directionVector,middle,-1);
  const flapPolygon=clipPolygon(rectangle,directionVector,middle,1);
  front.style.clipPath=polygonCss(frontPolygon);
  flap.style.clipPath=polygonCss(flapPolygon);

  const middleProjection=middle.x*directionVector.x+middle.y*directionVector.y;
  const a=1-2*directionVector.x*directionVector.x;
  const b=-2*directionVector.x*directionVector.y;
  const d=1-2*directionVector.y*directionVector.y;
  const e=2*middleProjection*directionVector.x;
  const f=2*middleProjection*directionVector.y;
  flap.style.transform=`matrix(${a},${b},${b},${d},${e},${f})`;
  const angle=Math.atan2(directionVector.y,directionVector.x)*180/Math.PI;
  const place=(element:HTMLElement,xOffset:number)=>{
   element.style.transform=`translate(${middle.x.toFixed(1)}px,${middle.y.toFixed(1)}px) rotate(${angle.toFixed(2)}deg) translate(${xOffset}px,${-diagonal/2}px)`;
  };
  place(roll,0);
  place(frontShade,-90);
  place(underShadow,0);
  const shade=Math.min(1,length/(.45*width));
  frontShade.style.opacity=String(shade);
  underShadow.style.opacity=String(shade);
  roll.style.opacity=String(Math.min(1,.4+shade));

  const reflected=flapPolygon.map(point=>{
   const distance=(point.x-middle.x)*directionVector.x+(point.y-middle.y)*directionVector.y;
   return {
    x:point.x-2*distance*directionVector.x,
    y:point.y-2*distance*directionVector.y
   };
  });
  shadow.style.clipPath=polygonCss(reflected.map(point=>({
   x:point.x+width-3,
   y:point.y+height/2+5
  })));
  shadow.style.opacity=String(shade);
 };
 const destroy=()=>{
  if(destroyed)return;
  destroyed=true;
  cancelAnimation();
  overlay.remove();
 };
 const surface:EpubTurnSurface={
  overlay,
  get cancelAnimation(){return cancelAnimation},
  set cancelAnimation(value:()=>void){cancelAnimation=value},
  setProgress:renderFold,
  destroy
 };
 renderFold(0);
 return surface;
}

export function animateEpubTurn(surface:EpubTurnSurface,from:number,to:number,startTilt=0){
 const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
 const duration=reducedMotion?1:760*Math.max(.3,Math.abs(to-from));
 if(duration<=1){
  surface.setProgress(to);
  return Promise.resolve();
 }
 return new Promise<void>(resolve=>{
  const startedAt=performance.now();
  let frame=0;
  let complete=false;
  const finish=()=>{
   if(complete)return;
   complete=true;
   cancelAnimationFrame(frame);
   surface.cancelAnimation=()=>{};
   resolve();
  };
  surface.cancelAnimation=finish;
  const tick=(now:number)=>{
   if(complete)return;
   const linear=Math.min(1,(now-startedAt)/duration);
   const eased=linear<0.5?4*linear*linear*linear:1-Math.pow(-2*linear+2,3)/2;
   surface.setProgress(from+(to-from)*eased,startTilt*(1-eased));
   if(linear<1)frame=requestAnimationFrame(tick);
   else finish();
  };
  frame=requestAnimationFrame(tick);
 });
}
