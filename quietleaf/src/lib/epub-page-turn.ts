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
 leaf:HTMLDivElement;
 cast:HTMLDivElement;
 startT:0|1;
 sign:-1|1;
 cancelAnimation:()=>void;
 setProgress:(progress:number)=>void;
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

function createPageWindow(source:EpubPageReference|null,className:string,width:number,height:number,parent:HTMLElement){
 const wrapper=document.createElement('div');
 wrapper.className=`epub-turn-page ${className}`;
 wrapper.style.width=`${width}px`;
 wrapper.style.height=`${height}px`;
 wrapper.style.overflow='hidden';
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
 const overlay=document.createElement('div');
 overlay.className='epub-turn-overlay';
 const rect=container.getBoundingClientRect();
 const hostRect=host.getBoundingClientRect();
 overlay.style.left=`${rect.left-hostRect.left}px`;
 overlay.style.top=`${rect.top-hostRect.top}px`;
 overlay.style.width=`${width}px`;
 overlay.style.height=`${height}px`;

 const under=document.createElement('div');
 under.className='epub-turn-under';
 const leaf=document.createElement('div');
 leaf.className='epub-turn-leaf';
 leaf.style.transformOrigin='left center';
 const front=document.createElement('div');
 front.className='epub-turn-face epub-turn-front';
 const back=document.createElement('div');
 back.className='epub-turn-face epub-turn-back';
 const cast=document.createElement('div');
 cast.className='epub-turn-cast';

 const frontSource=direction==='next'?from:to;
 const backSource=direction==='next'?to:from;
 leaf.append(front,back);
 overlay.append(under,leaf,cast);
 mount.appendChild(overlay);
 overlay.style.visibility='hidden';
 try{
  await Promise.all([
   createPageWindow(to,'epub-turn-under-page',width,height,under),
   createPageWindow(frontSource,'epub-turn-front-page',width,height,front),
   createPageWindow(backSource,'epub-turn-back-page',width,height,back)
  ]);
 }catch(error){
  overlay.remove();
  throw error;
 }
 overlay.style.visibility='visible';

 let destroyed=false;
 let cancelAnimation=()=>{};
 const startT=direction==='next'?0:1;
 const sign=direction==='next'?-1:1;
 const setProgress=(progress:number)=>{
  if(destroyed)return;
  const p=Math.max(0,Math.min(1,progress));
  const t=startT===0?p:1-p;
  const shade=Math.sin(Math.PI*t);
  leaf.style.transform=`rotateY(${sign*t*180}deg)`;
  leaf.style.setProperty('--s',String(shade));
  cast.style.setProperty('--s',String(shade));
 };
 const destroy=()=>{
  if(destroyed)return;
  destroyed=true;
  cancelAnimation();
  overlay.remove();
 };
 const surface:EpubTurnSurface={
  overlay,
  leaf,
  cast,
  startT,
  sign,
  get cancelAnimation(){return cancelAnimation},
  set cancelAnimation(value:()=>void){cancelAnimation=value},
  setProgress,
  destroy
 };
 setProgress(0);
 return surface;
}

export function animateEpubTurn(surface:EpubTurnSurface,from:number,to:number){
 const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
 const duration=reducedMotion?16:620*Math.abs(to-from);
 if(duration<=16){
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
   surface.setProgress(from+(to-from)*eased);
   if(linear<1)frame=requestAnimationFrame(tick);
   else finish();
  };
  frame=requestAnimationFrame(tick);
 });
}
