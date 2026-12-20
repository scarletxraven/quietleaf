import {useEffect,useRef,useState} from 'react';
import {RefreshCw,X} from 'lucide-react';
import {registerSW} from 'virtual:pwa-register';
import {preloadPdfWorker} from '../lib/covers';
import './update-prompt.css';

export default function UpdatePrompt(){
 const [visible,setVisible]=useState(false);
 const [available,setAvailable]=useState(false);
 const [updating,setUpdating]=useState(false);
 const updateServiceWorker=useRef<(reloadPage?:boolean)=>Promise<void>>(async()=>{});
 const dialogRef=useRef<HTMLElement>(null);

 useEffect(()=>{
  const preloadWorker=()=>{
   if(!navigator.serviceWorker.controller)return;
   void preloadPdfWorker().catch(error=>{
    console.error('The PDF reader worker could not be cached for offline use.',error);
   });
  };
  if('serviceWorker'in navigator)navigator.serviceWorker.addEventListener('controllerchange',preloadWorker);
  preloadWorker();
  const update=registerSW({
   immediate:true,
   onNeedRefresh(){
    setAvailable(true);
    setVisible(true);
   },
   onRegisteredSW(_swUrl,registration){
    if(!registration)return;
    void registration.update();
    const interval=window.setInterval(()=>{void registration.update()},60*60*1000);
    const checkOnVisible=()=>{
     if(document.visibilityState==='visible')void registration.update();
    };
    document.addEventListener('visibilitychange',checkOnVisible);
    (registration as ServiceWorkerRegistration&{__quietleafInterval?:number}).__quietleafInterval=interval;
   },
  });
  updateServiceWorker.current=update;

  return()=>{
   if('serviceWorker'in navigator){
    navigator.serviceWorker.removeEventListener('controllerchange',preloadWorker);
    navigator.serviceWorker.getRegistration().then(registration=>{
     if(!registration)return;
     const interval=(registration as ServiceWorkerRegistration&{__quietleafInterval?:number}).__quietleafInterval;
     if(interval!==undefined)window.clearInterval(interval);
    }).catch(()=>{});
   }
  };
 },[]);

 useEffect(()=>{
  if(!visible)return;
  const previousOverflow=document.body.style.overflow;
  document.body.style.overflow='hidden';
  dialogRef.current?.focus();
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.key==='Escape')setVisible(false);
  };
  document.addEventListener('keydown',onKeyDown);
  return()=>{
   document.body.style.overflow=previousOverflow;
   document.removeEventListener('keydown',onKeyDown);
  };
 },[visible]);

 async function downloadAndRefresh(){
  setUpdating(true);
  try{
   await updateServiceWorker.current(true);
  }catch{
   setUpdating(false);
  }
 }

 if(!available)return null;

 return <>{!visible&&<button className="update-prompt-reminder" type="button" onClick={()=>setVisible(true)}><RefreshCw size={15}/> Update available <span>Review</span></button>}{visible&&<div className="update-prompt-backdrop" onClick={()=>setVisible(false)}>
  <section
   className="update-prompt-dialog"
   role="dialog"
   aria-modal="true"
   aria-labelledby="update-prompt-title"
   aria-describedby="update-prompt-description"
   tabIndex={-1}
   ref={dialogRef}
   onClick={event=>event.stopPropagation()}
  >
   <button className="update-prompt-close" type="button" aria-label="Remind me later" onClick={()=>setVisible(false)}><X size={18}/></button>
   <div className="update-prompt-icon"><RefreshCw size={22}/></div>
   <p className="update-prompt-eyebrow">QUIETLEAF IS READY</p>
   <h2 id="update-prompt-title">A new update is available</h2>
   <p id="update-prompt-description">Download the latest version and refresh to use the newest improvements.</p>
   <div className="update-prompt-actions">
    <button className="update-prompt-primary" type="button" onClick={()=>void downloadAndRefresh()} disabled={updating}>
     <RefreshCw size={16}/>
     {updating?'Refreshing…':'Download & Refresh'}
    </button>
    <button className="update-prompt-later" type="button" onClick={()=>setVisible(false)}>Not now</button>
   </div>
  </section>
 </div>}</>;
}
