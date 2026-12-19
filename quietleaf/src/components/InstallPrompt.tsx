import {useEffect,useRef,useState} from 'react';
import {House,MoreHorizontal,Share,X} from 'lucide-react';
import {useStore} from '../lib/store';
import './install-prompt.css';

type InstallChoice={outcome:'accepted'|'dismissed';platform:string};
type InstallPromptEvent=Event&{
 prompt:()=>Promise<void>;
 userChoice:Promise<InstallChoice>;
};

const dismissedKey='quietleaf.home-screen-prompt-dismissed';
const installRequestEvent='quietleaf:install-request';
const installedEvent='quietleaf:app-installed';

function isInstalled(){
 const iosNavigator=navigator as Navigator&{standalone?:boolean};
 return window.matchMedia('(display-mode: standalone)').matches||iosNavigator.standalone===true;
}

function isAppleMobile(){
 return /iPhone|iPad|iPod/i.test(navigator.userAgent)||
  (navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
}

function saveDismissal(){
 try{
  localStorage.setItem(dismissedKey,'true');
  return '';
 }catch{
  return 'Could not save this preference in your browser.';
 }
}

export default function InstallPrompt(){
 const activeBook=useStore(state=>state.activeBook);
 const tab=useStore(state=>state.tab);
 const [invitationVisible,setInvitationVisible]=useState(false);
 const [dialogOpen,setDialogOpen]=useState(false);
 const [installAvailable,setInstallAvailable]=useState(false);
 const [showInstructions,setShowInstructions]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const dialogRef=useRef<HTMLElement>(null);
 const installEventRef=useRef<InstallPromptEvent|null>(null);
 const requestInstallRef=useRef<()=>void>(()=>{});

 useEffect(()=>{
  let dismissed=false;
  try{
   dismissed=localStorage.getItem(dismissedKey)==='true';
  }catch{
   setError('This browser could not save your install preference.');
  }
  const timer=!dismissed&&!isInstalled()&&!activeBook&&tab==='library'
   ?window.setTimeout(()=>{if(!isInstalled())setInvitationVisible(true)},5000)
   :undefined;

  const onBeforeInstallPrompt=(event:Event)=>{
   event.preventDefault();
   installEventRef.current=event as InstallPromptEvent;
   setInstallAvailable(true);
   setShowInstructions(false);
  };
  const onAppInstalled=()=>{
   if(timer!==undefined)window.clearTimeout(timer);
   const saveError=saveDismissal();
   if(saveError)setError(saveError);
   installEventRef.current=null;
   setInstallAvailable(false);
   setInvitationVisible(false);
   setDialogOpen(false);
   window.dispatchEvent(new Event(installedEvent));
  };
  const onInstallRequest=()=>requestInstallRef.current();

  window.addEventListener('beforeinstallprompt',onBeforeInstallPrompt);
  window.addEventListener('appinstalled',onAppInstalled);
  window.addEventListener(installRequestEvent,onInstallRequest);
  return()=>{
   if(timer!==undefined)window.clearTimeout(timer);
   window.removeEventListener('beforeinstallprompt',onBeforeInstallPrompt);
   window.removeEventListener('appinstalled',onAppInstalled);
   window.removeEventListener(installRequestEvent,onInstallRequest);
  };
 },[activeBook,tab]);

 useEffect(()=>{
  if(activeBook||tab!=='library')setInvitationVisible(false);
 },[activeBook,tab]);

 useEffect(()=>{
  if(!dialogOpen)return;
  const previousOverflow=document.body.style.overflow;
  document.body.style.overflow='hidden';
  dialogRef.current?.focus();
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.key==='Escape')setDialogOpen(false);
  };
  document.addEventListener('keydown',onKeyDown);
  return()=>{
   document.body.style.overflow=previousOverflow;
   document.removeEventListener('keydown',onKeyDown);
  };
 },[dialogOpen]);

 async function requestInstall(){
  const deferredPrompt=installEventRef.current;
  if(!deferredPrompt){
   setShowInstructions(true);
   setDialogOpen(true);
   return;
  }
  setBusy(true);
  setError('');
  try{
   await deferredPrompt.prompt();
   const choice=await deferredPrompt.userChoice;
   installEventRef.current=null;
   setInstallAvailable(false);
   if(choice.outcome==='accepted'){
    const saveError=saveDismissal();
    if(saveError)setError(saveError);
    setInvitationVisible(false);
    setDialogOpen(false);
    window.dispatchEvent(new Event(installedEvent));
   }else{
    setShowInstructions(true);
    setDialogOpen(true);
   }
  }catch{
   setError('The browser install prompt could not be opened. Use the setup steps instead.');
   installEventRef.current=null;
   setInstallAvailable(false);
   setShowInstructions(true);
   setDialogOpen(true);
  }finally{
   setBusy(false);
  }
 }

 requestInstallRef.current=()=>{void requestInstall()};

 function dismissPermanently(){
  const saveError=saveDismissal();
  if(saveError){
   setError(saveError);
   return;
  }
  setError('');
  setInvitationVisible(false);
  setDialogOpen(false);
 }

 const instructions=isAppleMobile()
  ?<>In Safari, tap <Share size={15} aria-hidden="true"/> <strong>Share</strong>, then choose <strong>Add to Home Screen</strong>.</>
  :/Android/i.test(navigator.userAgent)
   ?<>Open the browser menu <MoreHorizontal size={17} aria-hidden="true"/> and choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.</>
   :<>Open your browser menu or address bar and choose <strong>Install Quietleaf</strong> or <strong>Add to Home screen</strong>.</>;

 return <>
  {invitationVisible&&<aside className="install-invitation" aria-labelledby="install-invitation-title">
   <button className="install-invitation-close" type="button" aria-label="Don't remind me again" onClick={dismissPermanently}><X size={16}/></button>
   <p className="install-prompt-eyebrow">A LITTLE MORE ROOM TO READ</p>
   <h2 id="install-invitation-title">Your library, anywhere.</h2>
   <p>Install Quietleaf for a better reading experience.</p>
   <small>Free · Works offline · No account required</small>
   {error&&<span className="install-prompt-error" role="alert">{error}</span>}
   <div className="install-invitation-actions">
    <button className="install-invitation-primary" type="button" onClick={()=>void requestInstall()} disabled={busy}><House size={16}/>{busy?'Opening…':'Add to Home Screen'}</button>
    <button className="install-invitation-never" type="button" onClick={dismissPermanently}>Don't remind me again</button>
   </div>
  </aside>}
  {dialogOpen&&<div className="install-prompt-backdrop" onClick={()=>setDialogOpen(false)}>
   <section className="install-prompt-dialog" role="dialog" aria-modal="true" aria-labelledby="install-prompt-title" aria-describedby="install-prompt-description" tabIndex={-1} ref={dialogRef} onClick={event=>event.stopPropagation()}>
    <button className="install-prompt-close" type="button" aria-label="Close install instructions" onClick={()=>setDialogOpen(false)}><X size={18}/></button>
    <div className="install-prompt-icon"><House size={23}/></div>
    <p className="install-prompt-eyebrow">QUIETLEAF, READY WHEN YOU ARE</p>
    <h2 id="install-prompt-title">Add Quietleaf to your home screen</h2>
    <p id="install-prompt-description">Free · Works offline · No account required</p>
    {showInstructions
     ?<div className="install-prompt-instructions"><strong>What to do</strong><span>{instructions}</span></div>
     :<p className="install-prompt-description">Your browser will ask you to confirm before installation.</p>}
    {error&&<p className="install-prompt-error" role="alert">{error}</p>}
    <div className="install-prompt-actions">
     {showInstructions&&<button className="install-prompt-primary" type="button" onClick={dismissPermanently}>I've added it</button>}
     {installAvailable&&!showInstructions&&<button className="install-prompt-primary" type="button" onClick={()=>void requestInstall()} disabled={busy}>{busy?'Opening…':'Add to Home Screen'}</button>}
     <button className="install-prompt-never" type="button" onClick={dismissPermanently}>Don't remind me again</button>
    </div>
   </section>
  </div>}
 </>;
}

export function InstallAppSetting(){
 const [installed,setInstalled]=useState(isInstalled);

 useEffect(()=>{
  const onAppInstalled=()=>setInstalled(true);
  window.addEventListener('appinstalled',onAppInstalled);
  window.addEventListener(installedEvent,onAppInstalled);
  return()=>{
   window.removeEventListener('appinstalled',onAppInstalled);
   window.removeEventListener(installedEvent,onAppInstalled);
  };
 },[]);

 return <div className="settings-group">
  <p className="eyebrow">HOME SCREEN</p>
  <div className="setting-row">
   <div><strong>Install Quietleaf</strong><small>Add a shortcut for an app-like reading experience.</small></div>
   {installed
    ?<span className="install-setting-status">Installed</span>
    :<button className="install-setting-button" type="button" onClick={()=>window.dispatchEvent(new Event(installRequestEvent))}>Install App</button>}
  </div>
 </div>;
}
