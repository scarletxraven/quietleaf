import {useCallback,useEffect,useRef,useState} from 'react';
import type {Book} from './db';
import type {AppTab} from './store';
import {useStore} from './store';

export type ScreenTransition='tab'|'push'|'back';

type NavigationEntry=
 |{view:'tab';tab:AppTab;index:number}
 |{view:'reader';tab:AppTab;bookId:string;index:number};

const navigationStateKey='quietleafNavigation';
const tabs:AppTab[]=['library','activity','saved','settings'];

function readNavigationEntry(state:unknown):NavigationEntry|null{
 if(!state||typeof state!=='object')return null;
 const value=(state as Record<string,unknown>)[navigationStateKey];
 if(!value||typeof value!=='object')return null;
 const entry=value as Record<string,unknown>;
 if(!tabs.includes(entry.tab as AppTab))return null;
 const index=Number.isInteger(entry.index)?Number(entry.index):0;
 if(entry.view==='tab')return{view:'tab',tab:entry.tab as AppTab,index};
 if(entry.view==='reader'&&typeof entry.bookId==='string'){
  return{view:'reader',tab:entry.tab as AppTab,bookId:entry.bookId,index};
 }
 return null;
}

function historyStateWithEntry(entry:NavigationEntry){
 const current=window.history.state;
 const state=current&&typeof current==='object'&&!Array.isArray(current)
  ?{...current as Record<string,unknown>}
  :{};
 return{...state,[navigationStateKey]:entry};
}

export function useAppNavigation(){
 const books=useStore(state=>state.books);
 const activeBook=useStore(state=>state.activeBook);
 const tab=useStore(state=>state.tab);
 const booksRef=useRef(books);
 booksRef.current=books;
 const currentEntryRef=useRef<NavigationEntry|null>(null);
 const transitionTimerRef=useRef<number|null>(null);
 const [transition,setTransition]=useState<ScreenTransition|null>(null);

 const animate=useCallback((next:ScreenTransition)=>{
  setTransition(next);
  if(transitionTimerRef.current!==null)window.clearTimeout(transitionTimerRef.current);
  transitionTimerRef.current=window.setTimeout(()=>setTransition(null),320);
 },[]);

 useEffect(()=>{
  const store=useStore.getState();
  const initialEntry=readNavigationEntry(window.history.state)||
   (store.activeBook
    ?{view:'reader',tab:store.tab,bookId:store.activeBook.id,index:0} as const
    :{view:'tab',tab:store.tab,index:0} as const);
  if(!readNavigationEntry(window.history.state)){
   window.history.replaceState(historyStateWithEntry(initialEntry),'',window.location.href);
  }
  currentEntryRef.current=initialEntry;
  store.setTab(initialEntry.tab);
  if(initialEntry.view==='reader'){
   store.setActive(booksRef.current.find(book=>book.id===initialEntry.bookId)||null);
  }else{
   store.setActive(null);
  }

  const onPopState=(event:PopStateEvent)=>{
   const previous=currentEntryRef.current;
   const next=readNavigationEntry(event.state)||{view:'tab',tab:'library',index:0};
   currentEntryRef.current=next;
   animate(
    previous&&next.index<previous.index&&next.view==='tab'
     ?'back'
     :next.view==='reader'
      ?'push'
      :'tab'
   );
   const state=useStore.getState();
   state.setTab(next.tab);
   state.setActive(next.view==='reader'
    ?booksRef.current.find(book=>book.id===next.bookId)||null
    :null);
  };
  window.addEventListener('popstate',onPopState);
  return()=>{
   window.removeEventListener('popstate',onPopState);
   if(transitionTimerRef.current!==null)window.clearTimeout(transitionTimerRef.current);
  };
 },[animate]);

 useEffect(()=>{
  const entry=currentEntryRef.current;
  if(entry?.view!=='reader'||activeBook)return;
  const book=books.find(item=>item.id===entry.bookId);
  if(book)useStore.getState().setActive(book);
 },[activeBook,books]);

 const navigateToTab=useCallback((nextTab:AppTab)=>{
  const current=currentEntryRef.current||
   ({view:'tab',tab,index:0} satisfies NavigationEntry);
  if(current.view==='tab'&&current.tab===nextTab){
   useStore.getState().setTab(nextTab);
   if(nextTab==='library')window.scrollTo({top:0,behavior:'smooth'});
   return;
  }
  const next:NavigationEntry={view:'tab',tab:nextTab,index:current.index+1};
  window.history.pushState(historyStateWithEntry(next),'',window.location.href);
  currentEntryRef.current=next;
  useStore.getState().setActive(null);
  useStore.getState().setTab(nextTab);
  animate('tab');
 },[animate,tab]);

 const openBook=useCallback((book:Book)=>{
  const current=currentEntryRef.current||
   ({view:'tab',tab,index:0} satisfies NavigationEntry);
  if(current.view==='reader'&&current.bookId===book.id)return;
  const next:NavigationEntry={view:'reader',tab:useStore.getState().tab,bookId:book.id,index:current.index+1};
  window.history.pushState(historyStateWithEntry(next),'',window.location.href);
  currentEntryRef.current=next;
  useStore.getState().setActive(book);
  animate('push');
 },[animate,tab]);

 const closeReader=useCallback(()=>{
  const current=readNavigationEntry(window.history.state)||currentEntryRef.current;
  if(current?.view==='reader'&&window.history.length>1){
   window.history.back();
   return;
  }
  const next:NavigationEntry={view:'tab',tab:current?.tab||useStore.getState().tab,index:current?.index||0};
  window.history.replaceState(historyStateWithEntry(next),'',window.location.href);
  currentEntryRef.current=next;
  useStore.getState().setActive(null);
  animate('back');
 },[animate]);

 useEffect(()=>{
  const standalone=window.matchMedia('(display-mode: standalone)').matches||
   (navigator as Navigator&{standalone?:boolean}).standalone===true;
  if(!standalone)return;

  let start:{x:number;y:number}|null=null;
  const ignoredTargets='button,a,input,select,textarea,[contenteditable="true"],.textLayer,.annotationLayer,.selection-toolbar,.epub-stage';

  const onTouchStart=(event:TouchEvent)=>{
   if(event.touches.length!==1)return;
   const touch=event.touches[0];
   if(touch.clientX>24)return;
   const target=event.target;
   if(target instanceof Element&&target.closest(ignoredTargets))return;
   if(target instanceof Element){
    const pdfStage=target.closest<HTMLElement>('.pdf-stage');
    if(pdfStage&&pdfStage.scrollLeft>1)return;
   }
   start={x:touch.clientX,y:touch.clientY};
  };
  const onTouchMove=(event:TouchEvent)=>{
   if(!start||event.touches.length!==1)return;
   const touch=event.touches[0];
   const dx=touch.clientX-start.x;
   const dy=touch.clientY-start.y;
   if(Math.abs(dy)>Math.max(16,Math.abs(dx)*0.8))start=null;
  };
  const onTouchEnd=(event:TouchEvent)=>{
   if(!start)return;
   const touch=event.changedTouches[0];
   const dx=touch.clientX-start.x;
   const dy=touch.clientY-start.y;
   start=null;
   if(dx<90||Math.abs(dy)>Math.max(45,dx*0.7))return;
   if(window.getSelection()?.toString().trim())return;
   if((currentEntryRef.current?.index||0)>0)window.history.back();
  };
  const reset=()=>{start=null};
  document.addEventListener('touchstart',onTouchStart,{passive:true});
  document.addEventListener('touchmove',onTouchMove,{passive:true});
  document.addEventListener('touchend',onTouchEnd,{passive:true});
  document.addEventListener('touchcancel',reset,{passive:true});
  return()=>{
   document.removeEventListener('touchstart',onTouchStart);
   document.removeEventListener('touchmove',onTouchMove);
   document.removeEventListener('touchend',onTouchEnd);
   document.removeEventListener('touchcancel',reset);
  };
 },[]);

 return{navigateToTab,openBook,closeReader,transition};
}
