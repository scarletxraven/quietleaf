import {useCallback,useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type MouseEvent as ReactMouseEvent} from 'react';
import {Bookmark,ChevronLeft,ChevronRight,Minus,Plus,Settings,Check,StickyNote,MessageSquare,X} from 'lucide-react';
import {Document,Page,pdfjs} from 'react-pdf';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import 'react-pdf/dist/Page/TextLayer.css';
import '../reader-controls.css';
import '../epub-reader-overrides.css';
import ePub from 'epubjs';
import type {Book,Note,ReadingProgress,Session} from '../lib/db';
import {db} from '../lib/db';
import {useStore} from '../lib/store';
import {highlightColor,highlightPalette,type HighlightColor} from '../lib/annotations';

pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdfjs-dist/build/pdf.worker.min.mjs',import.meta.url).toString();

type PdfLocation=Pick<ReadingProgress,'position'|'scrollOffset'>;
type PdfZoomAnchor=PdfLocation&{
 xOffset:number;
 viewportX:number;
 viewportY:number;
};
type PendingSelection={
 label:string;
 position:number;
 startOffset?:number;
 endOffset?:number;
 epubCfi?:string;
};
type SwipeStart={x:number;y:number;startedAt:number};

type HighlightRegistry={set:(name:string,value:unknown)=>void;delete:(name:string)=>boolean};
type HighlightConstructor=new(...ranges:Range[])=>unknown;

function textOffset(root:HTMLElement,node:Node,offset:number){
 if(!root.contains(node))return null;
 const prefix=root.ownerDocument.createRange();
 prefix.selectNodeContents(root);
 try{
  prefix.setEnd(node,offset);
  return prefix.toString().length;
 }catch{
  return null;
 }
}

function rangeAtTextOffsets(root:HTMLElement,startOffset:number,endOffset:number){
 const walker=root.ownerDocument.createTreeWalker(root,NodeFilter.SHOW_TEXT);
 let start:Text|null=null;
 let end:Text|null=null;
 let startIndex=0;
 let endIndex=0;
 let consumed=0;
 let node:Node|null;
 while((node=walker.nextNode())){
  const text=node as Text;
  const next=consumed+text.length;
  if(!start&&startOffset<=next){start=text;startIndex=Math.max(0,startOffset-consumed)}
  if(endOffset<=next){end=text;endIndex=Math.max(0,endOffset-consumed);break}
  consumed=next;
 }
 if(!start||!end)return null;
 try{
  const range=root.ownerDocument.createRange();
  range.setStart(start,Math.min(startIndex,start.length));
  range.setEnd(end,Math.min(endIndex,end.length));
  return range;
 }catch{
  return null;
 }
}

function pdfTextOffset(root:HTMLElement,range:Range,atStart:boolean){
 const node=atStart?range.startContainer:range.endContainer;
 const offset=atStart?range.startOffset:range.endOffset;
 return textOffset(root,node,offset);
}

function readingAnchorY(stage:HTMLElement){
 const shell=stage.closest<HTMLElement>('.reader-shell');
 const header=shell?.querySelector<HTMLElement>('.reader-top');
 return (shell?.getBoundingClientRect().top||0)+(header?.offsetTop||0)+(header?.offsetHeight||65)+20;
}

function readPdfLocation(stage:HTMLElement):PdfLocation|null{
 const pages=Array.from(stage.querySelectorAll<HTMLElement>('[data-page]'));
 if(!pages.length)return null;
 const anchor=readingAnchorY(stage);
 const current=pages.find(page=>{
  const paper=page.querySelector<HTMLElement>('.react-pdf__Page');
  return paper&&paper.getBoundingClientRect().bottom>anchor;
 })||pages.at(-1);
 const paper=current?.querySelector<HTMLElement>('.react-pdf__Page');
 const rect=paper?.getBoundingClientRect();
 if(!current||!rect||rect.height<=0)return null;
 return {
  position:Number(current.dataset.page),
  scrollOffset:Math.max(0,Math.min(1,(anchor-rect.top)/rect.height))
 };
}

function scrollToPdfLocation(stage:HTMLElement,location:PdfLocation){
 const page=stage.querySelector<HTMLElement>(`[data-page="${location.position}"]`);
 const paper=page?.querySelector<HTMLElement>('.react-pdf__Page');
 const rect=paper?.getBoundingClientRect();
 if(!rect||rect.height<=0)return false;
 const stageRect=stage.getBoundingClientRect();
 const pageTop=rect.top-stageRect.top+stage.scrollTop;
 const anchorOffset=readingAnchorY(stage)-stageRect.top;
 stage.scrollTop=Math.max(0,pageTop+location.scrollOffset*rect.height-anchorOffset);
 return true;
}

function readPdfZoomAnchor(stage:HTMLElement,clientX:number,clientY:number):PdfZoomAnchor|null{
 const stageRect=stage.getBoundingClientRect();
 const pages=Array.from(stage.querySelectorAll<HTMLElement>('[data-page]'));
 const current=pages.find(page=>{
  const rect=page.querySelector<HTMLElement>('.react-pdf__Page')?.getBoundingClientRect();
  return rect&&clientX>=rect.left&&clientX<=rect.right&&clientY>=rect.top&&clientY<=rect.bottom;
 })||pages.find(page=>{
  const rect=page.querySelector<HTMLElement>('.react-pdf__Page')?.getBoundingClientRect();
  return rect&&rect.bottom>clientY;
 })||pages.at(-1);
 const rect=current?.querySelector<HTMLElement>('.react-pdf__Page')?.getBoundingClientRect();
 if(!current||!rect||rect.width<=0||rect.height<=0)return null;
 return {
  position:Number(current.dataset.page),
  xOffset:Math.max(0,Math.min(1,(clientX-rect.left)/rect.width)),
  scrollOffset:Math.max(0,Math.min(1,(clientY-rect.top)/rect.height)),
  viewportX:clientX-stageRect.left,
  viewportY:clientY-stageRect.top
 };
}

function scrollToPdfZoomAnchor(stage:HTMLElement,anchor:PdfZoomAnchor){
 const page=stage.querySelector<HTMLElement>(`[data-page="${anchor.position}"]`);
 const paper=page?.querySelector<HTMLElement>('.react-pdf__Page');
 const rect=paper?.getBoundingClientRect();
 if(!rect||rect.width<=0||rect.height<=0)return false;
 const stageRect=stage.getBoundingClientRect();
 stage.scrollLeft=Math.max(0,rect.left-stageRect.left+stage.scrollLeft+anchor.xOffset*rect.width-anchor.viewportX);
 stage.scrollTop=Math.max(0,rect.top-stageRect.top+stage.scrollTop+anchor.scrollOffset*rect.height-anchor.viewportY);
 return true;
}

function touchDistance(touches:TouchList){
 return Math.hypot(touches[0].clientX-touches[1].clientX,touches[0].clientY-touches[1].clientY);
}

function swipeDirection(start:SwipeStart,x:number,y:number):'next'|'prev'|null{
 const dx=x-start.x;
 const dy=y-start.y;
 if(Math.abs(dx)<55||Math.abs(dx)<Math.abs(dy)*1.3||Date.now()-start.startedAt>800)return null;
 return dx<0?'next':'prev';
}

export default function Reader({book,onClose,transition}:{book:Book;onClose:()=>void;transition?:'push'}){
 const {readerTheme,setReaderTheme,setReaderThemeLinked}=useStore();
 const [page,setPage]=useState(book.position||1);
 const pageRef=useRef(book.position||1);
 pageRef.current=page;
 const [pageInput,setPageInput]=useState(String(book.position||1));
 const [pages,setPages]=useState(book.totalPages||0);
 const [pdfReady,setPdfReady]=useState(false);
 const [pdfRestoreReady,setPdfRestoreReady]=useState(false);
 const [epubProgress,setEpubProgress]=useState(book.progress);
 const [bookFile,setBookFile]=useState<Blob|null>(null);
 const [epubRenditionReady,setEpubRenditionReady]=useState(false);
 const [epubEdge,setEpubEdge]=useState({start:true,end:false});
 const [epubBounds,setEpubBounds]=useState({atStart:true,atEnd:false});
 const epubBoundsRef=useRef({atStart:true,atEnd:false});
 const epubProgressRef=useRef(book.progress);
 const [visiblePdfPages,setVisiblePdfPages]=useState(()=>new Set([Math.max(1,book.position||1)]));
 const [pdfPageRatios,setPdfPageRatios]=useState<Record<number,number>>({});
 const [pdfPageDimensions,setPdfPageDimensions]=useState<Record<number,{width:number;height:number}>>({});
 const [pdfPagesWithoutText,setPdfPagesWithoutText]=useState(()=>new Set<number>());
 const [pdfAvailableWidth,setPdfAvailableWidth]=useState(()=>window.innerWidth);
 const [controls,setControls]=useState(true);
 const [showSettings,setShowSettings]=useState(false);
 const [fontSize,setFontSize]=useState(18);
 const [zoom,setZoom]=useState(100);
 const [readerLayout,setReaderLayout]=useState<'scroll'|'pages'>(()=>book.format==='EPUB'?'pages':'scroll');
 const [noteText,setNoteText]=useState('');
 const [noteKind,setNoteKind]=useState<'note'|'bookmark'|'highlight'>('note');
 const [showNote,setShowNote]=useState(false);
 const [notes,setNotes]=useState<Note[]>([]);
 const [pendingSelection,setPendingSelection]=useState<PendingSelection|null>(null);
 const [selectedColor,setSelectedColor]=useState<HighlightColor>('yellow');
 const [error,setError]=useState('');
 const [saveError,setSaveError]=useState('');
 const epubRef=useRef<HTMLDivElement>(null);
 const pdfStageRef=useRef<HTMLDivElement>(null);
 const pdfZoomLayerRef=useRef<HTMLDivElement>(null);
 const renditionRef=useRef<any>(null);
 const epubLocationsRef=useRef<any>(null);
 const lastEpubSwipeAtRef=useRef(0);
 const selectedTextRef=useRef<Selection|null>(null);
 const pendingSelectionRef=useRef<PendingSelection|null>(null);
 const progressRef=useRef<ReadingProgress>({
  bookId:book.id,
  progress:book.progress,
  position:book.position,
  scrollOffset:book.scrollOffset,
  totalPages:book.totalPages,
  completed:book.completed,
  readingSeconds:book.readingSeconds,
  pagesRead:book.pagesRead,
  epubCfi:book.epubCfi,
  updatedAt:Date.now()
 });
 const restoredScrollRef=useRef(false);
 const pendingChromePositionRef=useRef<PdfLocation|null>(null);
 const pendingZoomAnchorRef=useRef<PdfZoomAnchor|null>(null);
 const pinchStartRef=useRef<{distance:number;zoom:number;midpointX:number;midpointY:number;layerLeft:number;layerTop:number}|null>(null);
 const pinchZoomRef=useRef<number|null>(null);
 const pinchAnchorRef=useRef<PdfZoomAnchor|null>(null);
 const pageSwipeStartRef=useRef<SwipeStart|null>(null);
 const pointerSwipeStartsRef=useRef(new Map<number,SwipeStart>());
 const lastPageSwipeAtRef=useRef(0);
 const lastPinchEndRef=useRef(0);
 const lastTapRef=useRef(0);
 const zoomRef=useRef(zoom);
 zoomRef.current=zoom;
 const appliedEpubAnnotationsRef=useRef(new Set<string>());
 const readingTapHandlerRef=useRef<()=>void>(()=>{});
 const furthestTrackedPageRef=useRef(book.position||1);
 const epubInitialPageResolvedRef=useRef(book.format!=='EPUB');
 const furthestEpubIndexRef=useRef<number|null>(null);
 const furthestEpubProgressRef=useRef(0);
 const furthestEpubPageRef=useRef(book.position||1);

 useEffect(()=>{
  let cancelled=false;
  db.notes().then(allNotes=>{
   if(!cancelled)setNotes(allNotes.filter(note=>note.bookId===book.id));
  }).catch(()=>{
   if(!cancelled)setSaveError('Saved notes and highlights could not be loaded.');
  });
  return()=>{cancelled=true};
 },[book.id]);

 const applyPdfHighlights=useCallback(()=>{
  const css=window.CSS as typeof CSS&{highlights?:HighlightRegistry};
  const HighlightClass=(window as Window&{Highlight?:HighlightConstructor}).Highlight;
  const registry=css.highlights;
  if(!registry||!HighlightClass)return;
  for(const color of highlightPalette)registry.delete(`quietleaf-highlight-${color.id}`);
  const rangesByColor=new Map<HighlightColor,Range[]>();
  const wrappers=document.querySelectorAll<HTMLElement>('.reader-shell .pdf-page-wrap');
  wrappers.forEach(wrapper=>{
   const pageNumber=Number(wrapper.dataset.page);
   const textLayer=wrapper.querySelector<HTMLElement>('.textLayer');
   if(!textLayer)return;
   notes.filter(note=>note.kind==='highlight'&&note.position===pageNumber&&note.startOffset!==undefined&&note.endOffset!==undefined).forEach(note=>{
    const range=rangeAtTextOffsets(textLayer,note.startOffset!,note.endOffset!);
    if(!range)return;
    const color=highlightPalette.find(item=>item.id===note.color)?.id||'yellow';
    const colorRanges=rangesByColor.get(color)||[];
    colorRanges.push(range);
    rangesByColor.set(color,colorRanges);
   });
  });
  rangesByColor.forEach((ranges,color)=>registry.set(`quietleaf-highlight-${color}`,new HighlightClass(...ranges)));
 },[notes]);

 function capturePdfSelection(){
  const selection=window.getSelection();
  if(!selection||selection.isCollapsed||!selection.toString().trim())return;
  const range=selection.getRangeAt(0);
  const anchor=range.commonAncestorContainer.nodeType===Node.ELEMENT_NODE
   ?range.commonAncestorContainer as Element
   :range.commonAncestorContainer.parentElement;
  const wrapper=anchor?.closest<HTMLElement>('.pdf-page-wrap');
  const textLayer=wrapper?.querySelector<HTMLElement>('.textLayer');
  if(!wrapper||!textLayer)return;
  const startOffset=pdfTextOffset(textLayer,range,true);
  const endOffset=pdfTextOffset(textLayer,range,false);
  if(startOffset===null||endOffset===null||endOffset<=startOffset)return;
  selectedTextRef.current=selection;
  setPendingSelection({
   label:selection.toString().trim(),
   position:Number(wrapper.dataset.page)||page,
   startOffset,
   endOffset
  });
  setControls(true);
 }

 function capturePdfSelectionAfterTouch(){
  window.setTimeout(capturePdfSelection,0);
 }

 function updatePdfPageDimensions(pageNumber:number,pageWidth:number,pageHeight:number,rotation=0){
  if(pageWidth<=0||pageHeight<=0)return;
  const normalizedRotation=((rotation%360)+360)%360;
  const width=normalizedRotation%180===90?pageHeight:pageWidth;
  const height=normalizedRotation%180===90?pageWidth:pageHeight;
  const ratio=width/height;
  const dimensions={width:Math.max(1,Math.floor(width)),height:Math.max(1,Math.floor(height))};
  setPdfPageRatios(current=>current[pageNumber]===ratio?current:{...current,[pageNumber]:ratio});
  setPdfPageDimensions(current=>current[pageNumber]?.width===dimensions.width&&current[pageNumber]?.height===dimensions.height?current:{...current,[pageNumber]:dimensions});
 }

 function updatePdfPageText(pageNumber:number,hasText:boolean){
  setPdfPagesWithoutText(current=>{
   if(hasText?!current.has(pageNumber):current.has(pageNumber))return current;
   const next=new Set(current);
   if(hasText)next.delete(pageNumber);
   else next.add(pageNumber);
   return next;
  });
 }

 function markPdfPageLoaded(pageNumber:number){
  const target=Math.min(Math.max(1,book.position||1),pages||book.totalPages||1);
  if(pageNumber===target)setPdfRestoreReady(true);
 }

 useEffect(()=>{applyPdfHighlights()},[applyPdfHighlights]);

 useEffect(()=>{
  const stage=pdfStageRef.current;
  if(book.format!=='PDF'||readerLayout!=='scroll'||!stage||!pages)return;
  const observer=new IntersectionObserver(entries=>{
   setVisiblePdfPages(current=>{
    const next=new Set(current);
    entries.forEach(entry=>{
     const pageNumber=Number((entry.target as HTMLElement).dataset.page);
     if(!pageNumber)return;
     if(entry.isIntersecting)next.add(pageNumber);
     else next.delete(pageNumber);
    });
    return next.size===current.size&&[...next].every(pageNumber=>current.has(pageNumber))?current:next;
   });
  },{root:stage,rootMargin:'600px 0px'});
  stage.querySelectorAll<HTMLElement>('.pdf-page-wrap').forEach(page=>observer.observe(page));
  return()=>observer.disconnect();
 },[book.format,readerLayout,pages,pdfReady,zoom]);

 const saveProgress=useCallback(async(patch:Partial<ReadingProgress>={},session?:Session,previousSession?:Session):Promise<boolean>=>{
  const next={...progressRef.current,...patch,bookId:book.id,updatedAt:Date.now()};
  progressRef.current=next;
  try{
   if(session)await db.saveCheckpoint(next,session,previousSession);
   else await db.putProgress(next);
   setSaveError('');
   return true;
  }catch{
   setSaveError('Reading progress could not be saved. Check available browser storage.');
   return false;
  }
 },[book.id]);

 useEffect(()=>{
  let cancelled=false;
  db.bookFile(book.id).then(file=>{
   if(cancelled)return;
   if(!file){setError('The stored book file could not be found on this device.');return}
   setBookFile(file);
  }).catch(()=>{
   if(!cancelled)setError('The stored book file could not be opened from this device.');
  });
  return()=>{cancelled=true};
 },[book.id]);

 useEffect(()=>{
  let active=true;
  if(book.format==='EPUB')return;
  const settingKey='readerLayout';
  const defaultLayout='scroll' as const;
  db.setting<'scroll'|'pages'>(settingKey,defaultLayout).then(layout=>{
   if(active)setReaderLayout(layout);
  }).catch(()=>{
   if(active)setReaderLayout(defaultLayout);
  });
  return()=>{active=false};
 },[book.format]);

 useLayoutEffect(()=>{
  if(book.format!=='PDF')return;
  const stage=pdfStageRef.current;
  if(!stage)return;
  const measure=()=>{
   const style=window.getComputedStyle(stage);
   const padding=parseFloat(style.paddingLeft)+parseFloat(style.paddingRight);
   const width=Math.max(1,Math.floor(stage.clientWidth-padding));
   setPdfAvailableWidth(current=>current===width?current:width);
  };
  measure();
  const observer=new ResizeObserver(measure);
  observer.observe(stage);
  return()=>observer.disconnect();
 },[book.format]);

 useEffect(()=>{
  const stage=pdfStageRef.current;
  if(book.format!=='PDF'||!stage)return;
  const onTouchStart=(event:TouchEvent)=>{
   if(readerLayout==='pages'&&event.touches.length===1){
    const touch=event.touches[0];
    pageSwipeStartRef.current={x:touch.clientX,y:touch.clientY,startedAt:Date.now()};
   }else{
    pageSwipeStartRef.current=null;
   }
   if(event.touches.length!==2){
    if(event.touches.length>2){
     pinchStartRef.current=null;
     pinchZoomRef.current=null;
     pinchAnchorRef.current=null;
     const layer=pdfZoomLayerRef.current;
     if(layer)layer.style.transform='';
    }
    return;
   }
   if(window.getSelection()?.toString().trim())return;
   const distance=touchDistance(event.touches);
   if(distance<=0)return;
   const centerX=(event.touches[0].clientX+event.touches[1].clientX)/2;
   const centerY=(event.touches[0].clientY+event.touches[1].clientY)/2;
   const layer=pdfZoomLayerRef.current;
   const stageRect=stage.getBoundingClientRect();
   const layerRect=layer?.getBoundingClientRect();
   if(!layer||!layerRect)return;
   const layerLeft=layerRect.left-stageRect.left+stage.scrollLeft;
   const layerTop=layerRect.top-stageRect.top+stage.scrollTop;
   pinchStartRef.current={
    distance,
    zoom:zoomRef.current,
    midpointX:centerX-layerRect.left,
    midpointY:centerY-layerRect.top,
    layerLeft,
    layerTop
   };
   pinchZoomRef.current=null;
   pinchAnchorRef.current=readPdfZoomAnchor(stage,centerX,centerY);
   lastTapRef.current=0;
  };
  const onTouchMove=(event:TouchEvent)=>{
   const start=pinchStartRef.current;
   if(event.touches.length!==2||!start||window.getSelection()?.toString().trim())return;
   if(event.cancelable)event.preventDefault();
   const distance=touchDistance(event.touches);
   if(distance<=0)return;
   const centerX=(event.touches[0].clientX+event.touches[1].clientX)/2;
   const centerY=(event.touches[0].clientY+event.touches[1].clientY)/2;
   const rawZoom=Math.max(50,Math.min(300,start.zoom*distance/start.distance));
   const previewScale=rawZoom/start.zoom;
   const stageRect=stage.getBoundingClientRect();
   const currentLayerX=centerX-stageRect.left+stage.scrollLeft-start.layerLeft;
   const currentLayerY=centerY-stageRect.top+stage.scrollTop-start.layerTop;
   const translateX=currentLayerX-start.midpointX*previewScale;
   const translateY=currentLayerY-start.midpointY*previewScale;
   const layer=pdfZoomLayerRef.current;
   if(layer){
    layer.style.transformOrigin='0 0';
    layer.style.transform=`translate3d(${translateX}px,${translateY}px,0) scale(${previewScale})`;
   }
   pinchZoomRef.current=Math.max(50,Math.min(300,Math.round(rawZoom/10)*10));
   // Keep the actual point beneath the moving pinch midpoint as the commit anchor.
   pinchAnchorRef.current=readPdfZoomAnchor(stage,centerX,centerY);
  };
  const finishPinch=()=>{
   const nextZoom=pinchZoomRef.current;
   const anchor=pinchAnchorRef.current;
   pinchStartRef.current=null;
   pinchZoomRef.current=null;
   pinchAnchorRef.current=null;
   if(nextZoom===null){
    const layer=pdfZoomLayerRef.current;
    if(layer)layer.style.transform='';
    return;
   }
   lastPinchEndRef.current=Date.now();
   if(nextZoom===zoomRef.current){
    const layer=pdfZoomLayerRef.current;
    if(layer)layer.style.transform='';
    return;
   }
   if(readerLayout==='scroll')pendingZoomAnchorRef.current=anchor;
   setZoom(nextZoom);
   setControls(true);
  };
  const turnFromTouch=(start:SwipeStart|null,x:number,y:number)=>{
   if(!start||Date.now()-lastPageSwipeAtRef.current<400||window.getSelection()?.toString().trim())return;
   const direction=swipeDirection(start,x,y);
   if(!direction)return;
   lastPageSwipeAtRef.current=Date.now();
   turnPdfPage(direction);
  };
  const onTouchEnd=(event:TouchEvent)=>{
   if(readerLayout==='pages'&&event.touches.length===0&&event.changedTouches.length===1){
    const start=pageSwipeStartRef.current;
    pageSwipeStartRef.current=null;
    const touch=event.changedTouches[0];
    turnFromTouch(start,touch.clientX,touch.clientY);
   }
   if(event.touches.length<2)finishPinch();
  };
  const onTouchCancel=()=>{
   pageSwipeStartRef.current=null;
   finishPinch();
  };
  const onPointerDown=(event:PointerEvent)=>{
   if(readerLayout!=='pages'||event.pointerType!=='touch')return;
   const starts=pointerSwipeStartsRef.current;
   if(starts.size){
    starts.clear();
    return;
   }
   starts.set(event.pointerId,{x:event.clientX,y:event.clientY,startedAt:Date.now()});
  };
  const onPointerUp=(event:PointerEvent)=>{
   const starts=pointerSwipeStartsRef.current;
   const start=starts.get(event.pointerId);
   starts.delete(event.pointerId);
   if(!start||starts.size||Date.now()-lastPageSwipeAtRef.current<400||window.getSelection()?.toString().trim())return;
   const direction=swipeDirection(start,event.clientX,event.clientY);
   if(!direction)return;
   lastPageSwipeAtRef.current=Date.now();
   turnPdfPage(direction);
  };
  const onPointerCancel=(event:PointerEvent)=>pointerSwipeStartsRef.current.delete(event.pointerId);
  stage.addEventListener('touchstart',onTouchStart,{passive:true});
  stage.addEventListener('touchmove',onTouchMove,{passive:false});
  stage.addEventListener('touchend',onTouchEnd,{passive:true});
  stage.addEventListener('touchcancel',onTouchCancel,{passive:true});
  stage.addEventListener('pointerdown',onPointerDown,{passive:true});
  stage.addEventListener('pointerup',onPointerUp,{passive:true});
  stage.addEventListener('pointercancel',onPointerCancel,{passive:true});
  return()=>{
   stage.removeEventListener('touchstart',onTouchStart);
   stage.removeEventListener('touchmove',onTouchMove);
   stage.removeEventListener('touchend',onTouchEnd);
   stage.removeEventListener('touchcancel',onTouchCancel);
   stage.removeEventListener('pointerdown',onPointerDown);
   stage.removeEventListener('pointerup',onPointerUp);
   stage.removeEventListener('pointercancel',onPointerCancel);
   const layer=pdfZoomLayerRef.current;
   if(layer)layer.style.transform='';
   pinchStartRef.current=null;
   pinchZoomRef.current=null;
   pinchAnchorRef.current=null;
   pageSwipeStartRef.current=null;
   pointerSwipeStartsRef.current.clear();
  };
 },[book.format,readerLayout]);

 useEffect(()=>{
  const startedAt=Date.now();
  let session:Session={id:crypto.randomUUID(),bookId:book.id,startedAt,endedAt:null,seconds:0};
  const baseReadingSeconds=book.readingSeconds;
  let totalSessionSeconds=0;
  let lastTick=startedAt;
  let wasVisible=document.visibilityState==='visible';

  const checkpoint=async(closeSession=false)=>{
   const now=Date.now();
   const elapsed=Math.floor((now-lastTick)/1000);
   const countedSeconds=wasVisible&&elapsed>0&&elapsed<90?elapsed:0;
   let previousSession:Session|undefined;
   if(new Date(session.startedAt).toDateString()!==new Date(now).toDateString()){
    const midnight=new Date(now);
    midnight.setHours(0,0,0,0);
    const secondsBeforeMidnight=countedSeconds>0&&lastTick<midnight.getTime()
     ?Math.min(countedSeconds,Math.floor((midnight.getTime()-lastTick)/1000))
     :0;
    session={...session,seconds:session.seconds+secondsBeforeMidnight,endedAt:midnight.getTime()};
    if(session.seconds>0)previousSession=session;
    session={id:crypto.randomUUID(),bookId:book.id,startedAt:midnight.getTime(),endedAt:null,seconds:countedSeconds-secondsBeforeMidnight};
   }else{
    session.seconds+=countedSeconds;
   }
   totalSessionSeconds+=countedSeconds;
   lastTick=now;
   wasVisible=document.visibilityState==='visible';
   if(closeSession)session.endedAt=now;
   const pdfLocation=pdfStageRef.current?readPdfLocation(pdfStageRef.current):null;
   try{
    await saveProgress(
     {...(pdfLocation||{}),readingSeconds:baseReadingSeconds+totalSessionSeconds},
     session.seconds>0?session:previousSession,
     session.seconds>0?previousSession:undefined
    );
   }catch{
    setSaveError('Reading activity could not be saved. Check available browser storage.');
   }
  };
  const onVisibilityChange=()=>{void checkpoint()};
  const onPageHide=()=>{void checkpoint(true)};
  const interval=window.setInterval(()=>{if(document.visibilityState==='visible')void checkpoint()},15000);
  document.addEventListener('visibilitychange',onVisibilityChange);
  window.addEventListener('pagehide',onPageHide);
  void db.touchBook(book.id,startedAt).catch(()=>setSaveError('Reading activity could not be saved.'));

  return()=>{
   window.clearInterval(interval);
   document.removeEventListener('visibilitychange',onVisibilityChange);
   window.removeEventListener('pagehide',onPageHide);
   void checkpoint(true);
  };
 },[book.id,book.readingSeconds,saveProgress]);

 useEffect(()=>{
  const epubElement=epubRef.current;
  if(book.format==='EPUB'&&bookFile&&epubElement){
   let active=true;
   let cleanup:()=>void=()=>{};
   setEpubRenditionReady(false);
   void bookFile.arrayBuffer().then(bookData=>{
    if(!active)return;
    try{
    const epubBook=ePub(bookData);
    const rendition=epubBook.renderTo(epubElement,{
     width:'100%',
     height:'100%',
     manager:'continuous',
     flow:'paginated',
     spread:'none',
     snap:false
    });
    renditionRef.current=rendition;
    setEpubRenditionReady(true);
    // Generate stable book-wide EPUB locations for PDF-style page navigation.
    void epubBook.ready.then(()=>epubBook.locations.generate(1000)).then(()=>{
     if(!active)return;
     epubLocationsRef.current=epubBook.locations;
     const total=epubBook.locations.length();
     if(total>0){
      setPages(total);
      // Reconcile the initial position after the location index is ready.
      // The first relocated event can arrive before EPUB locations exist.
      const current=rendition.currentLocation() as any;
      if(current?.start)onRelocated(current);
     }
    }).catch(()=>{/* Reading remains available if location indexing fails. */});
    const contentDocuments:Document[]=[];
    const clickHandlers=new Map<Document,()=>void>();
    const selectionCaptureHandlers=new Map<Document,()=>void>();
    const keyHandlers=new Map<Document,(event:KeyboardEvent)=>void>();
    const wheelHandlers=new Map<Document,(event:WheelEvent)=>void>();
    const disposers:Array<()=>void>=[];
    // Swipe = exactly one page, through the same turnEpub() the buttons use.
    const bindSwipe=(target:Document|HTMLElement,isSelecting:()=>boolean)=>{
     let start:SwipeStart|null=null;
     const down=(event:TouchEvent)=>{
      start=event.touches.length===1?{x:event.touches[0].clientX,y:event.touches[0].clientY,startedAt:Date.now()}:null;
     };
     const move=(event:TouchEvent)=>{
      if(!start||event.touches.length!==1||isSelecting())return;
      const dx=event.touches[0].clientX-start.x;
      const dy=event.touches[0].clientY-start.y;
      if(Math.abs(dx)>24&&Math.abs(dx)>Math.abs(dy)*1.15&&event.cancelable)event.preventDefault();
     };
     const up=(event:TouchEvent)=>{
      const begun=start;
      start=null;
      if(!begun||event.changedTouches.length!==1||isSelecting())return;
      if(Date.now()-lastEpubSwipeAtRef.current<500)return;
      const direction=swipeDirection(begun,event.changedTouches[0].clientX,event.changedTouches[0].clientY);
      if(!direction)return;
      lastEpubSwipeAtRef.current=Date.now();
      turnEpub(direction);
     };
     const cancel=()=>{start=null;};
     target.addEventListener('touchstart',down as EventListener,{passive:true});
     target.addEventListener('touchmove',move as EventListener,{passive:false});
     target.addEventListener('touchend',up as EventListener,{passive:true});
     target.addEventListener('touchcancel',cancel,{passive:true});
     disposers.push(()=>{
      target.removeEventListener('touchstart',down as EventListener);
      target.removeEventListener('touchmove',move as EventListener);
      target.removeEventListener('touchend',up as EventListener);
      target.removeEventListener('touchcancel',cancel);
     });
    };
    rendition.hooks.content.register((contents:any)=>{
     const contentDocument=contents.document as Document;
     const toggleControls=()=>{
      if(pendingSelectionRef.current){
       clearPendingSelection();
       return;
      }
      if(contentDocument.getSelection()?.toString().trim())return;
      readingTapHandlerRef.current();
     };
     // Horizontal reading: the page scrolls sideways natively (touch drag,
     // trackpad, scrollbar). Add arrow keys and mouse-wheel support on top.
     const onKeyDown=(event:KeyboardEvent)=>{
      if(event.key==='ArrowRight'||event.key==='PageDown'){event.preventDefault();turnEpub('next');}
      else if(event.key==='ArrowLeft'||event.key==='PageUp'){event.preventDefault();turnEpub('prev');}
     };
     const onWheel=(event:WheelEvent)=>{
      if(Math.abs(event.deltaY)<=Math.abs(event.deltaX))return;
      const scroller=(rendition as any).manager?.container as HTMLElement|undefined;
      if(!scroller)return;
      event.preventDefault();
      if(Date.now()-lastEpubSwipeAtRef.current<500)return;
      lastEpubSwipeAtRef.current=Date.now();
      turnEpub(event.deltaY>0?'next':'prev');
     };
     contentDocument.addEventListener('click',toggleControls);
     contentDocument.addEventListener('keydown',onKeyDown);
     contentDocument.addEventListener('wheel',onWheel,{passive:false});
     // The browser must not claim horizontal drags, or touchend never reads as a swipe.
     contentDocument.documentElement.style.touchAction='pan-y';
     if(contentDocument.body)contentDocument.body.style.touchAction='pan-y';
     bindSwipe(contentDocument,()=>!!contentDocument.getSelection()?.toString().trim());
     const captureSelection=()=>{
      window.setTimeout(()=>{
       const selection=contentDocument.getSelection();
       if(!selection||selection.isCollapsed||!selection.toString().trim())return;
       try{
        const cfi=(contents as any).cfiFromRange(selection.getRangeAt(0));
        if(cfi)onSelected(cfi,contents);
       }catch{/* Selection can be transient while the browser updates its range. */}
      },0);
     };
     contentDocument.addEventListener('mouseup',captureSelection);
     contentDocument.addEventListener('touchend',captureSelection,{passive:true});
     selectionCaptureHandlers.set(contentDocument,captureSelection);
     contentDocuments.push(contentDocument);
     clickHandlers.set(contentDocument,toggleControls);
     keyHandlers.set(contentDocument,onKeyDown);
     wheelHandlers.set(contentDocument,onWheel);
    });
    const onSelected=(epubCfi:string,contents:any)=>{
     if(!active||!epubCfi)return;
     const contentDocument=contents.document as Document;
     const selection=contentDocument.getSelection();
     if(!selection||selection.isCollapsed||!selection.toString().trim())return;
     selectedTextRef.current=selection;
     const pending={
      label:selection.toString().trim(),
      position:progressRef.current.position||1,
      epubCfi
     };
     pendingSelectionRef.current=pending;
     setPendingSelection(pending);
     setControls(true);
     setShowSettings(false);
    };
    const onRelocated=(location:any)=>{
     if(!active)return;
     const current=location.start;
     const bounds={atStart:!!location.atStart,atEnd:!!location.atEnd};
     epubBoundsRef.current=bounds;
     setEpubBounds(bounds);
     const displayed=current.displayed;
     const progress=Math.max(0,Math.min(100,(current.percentage||0)*100));
     epubProgressRef.current=progress;
     const locations=epubLocationsRef.current;
     const totalLocations=locations?.length()||pages;
     const locationIndex=locations&&current.cfi?locations.locationFromCfi(current.cfi):-1;
     // displayed.page is only a chapter-local page number. Use the book-wide
     // percentage as a fallback so a multi-chapter EPUB never gets stuck at
     // the last page number of its first spine item.
     const percentagePage=totalLocations>0?Math.max(1,Math.min(totalLocations,Math.ceil((current.percentage||0)*totalLocations))):1;
     const currentPage=locationIndex>=0?locationIndex+1:(totalLocations>0?percentagePage:(displayed?.page||1));
     pageRef.current=currentPage;
     const currentIndex=typeof current.index==='number'?current.index:0;
     if(locations){const total=locations.length();if(total>0&&total!==pages)setPages(total);}
     setPageInput(String(currentPage));
     if(!epubInitialPageResolvedRef.current){
      furthestTrackedPageRef.current=currentPage;
      epubInitialPageResolvedRef.current=true;
      furthestEpubIndexRef.current=currentIndex;
      furthestEpubProgressRef.current=progress;
      furthestEpubPageRef.current=currentPage;
     }else{
      const furthestIndex=furthestEpubIndexRef.current;
      const advancedSection=furthestIndex!==null&&currentIndex>furthestIndex;
      const advancedPage=furthestIndex===currentIndex&&progress>furthestEpubProgressRef.current&&currentPage>furthestEpubPageRef.current;
      if(advancedSection||advancedPage){
       const increment=advancedSection?1:currentPage-furthestEpubPageRef.current;
       void saveProgress({pagesRead:progressRef.current.pagesRead+increment});
       furthestEpubIndexRef.current=currentIndex;
       furthestEpubProgressRef.current=progress;
       furthestEpubPageRef.current=currentPage;
      }
     }
     setPage(currentPage);
     setEpubProgress(progress);
     void saveProgress({
      epubCfi:current.cfi,
      position:currentPage,
      progress
     });
    };
    const onWindowKey=(event:KeyboardEvent)=>{
     const target=event.target as HTMLElement|null;
     if(target&&(target.tagName==='INPUT'||target.tagName==='TEXTAREA'||target.isContentEditable))return;
     if(event.key==='ArrowRight'||event.key==='PageDown'){event.preventDefault();turnEpub('next');}
     else if(event.key==='ArrowLeft'||event.key==='PageUp'){event.preventDefault();turnEpub('prev');}
    };
    window.addEventListener('keydown',onWindowKey);
    // Single source of truth for horizontal position: the scroller's scrollLeft.
    // Snap to the nearest page boundary when scrolling settles, and keep the
    // prev/next buttons in sync with the real position.
    let scroller:HTMLElement|undefined;
    let snapTimer=0;
    const syncEdges=()=>{
     if(!scroller)return;
     const max=scroller.scrollWidth-scroller.clientWidth;
     const next={start:scroller.scrollLeft<=2,end:scroller.scrollLeft>=max-2};
     setEpubEdge(prev=>prev.start===next.start&&prev.end===next.end?prev:next);
    };
    const onScrollSettled=()=>{
     if(!scroller)return;
     syncEdges();
     window.clearTimeout(snapTimer);
     snapTimer=window.setTimeout(()=>{
      const el=scroller;
      const delta=epubPageDelta(rendition);
      if(!el||!delta)return;
      const max=el.scrollWidth-el.clientWidth;
      const target=Math.min(max,Math.round(el.scrollLeft/delta)*delta);
      if(Math.abs(target-el.scrollLeft)>1)el.scrollTo({left:target,behavior:'smooth'});
     },140);
    };
    // The epub.js scroller only exists once the first section is displayed.
    const attachScroller=()=>{
     const found=(rendition as any).manager?.container as HTMLElement|undefined;
     if(!found||found===scroller)return;
     scroller?.removeEventListener('scroll',onScrollSettled);
     scroller=found;
     scroller.addEventListener('scroll',onScrollSettled,{passive:true});
     bindSwipe(found,()=>false);
     syncEdges();
    };
    const onLayoutChange=()=>{attachScroller();syncEdges();};
    window.addEventListener('resize',onScrollSettled);
    [0,150,500,1200,2500].forEach(ms=>window.setTimeout(onLayoutChange,ms));
    rendition.on('relocated',onLayoutChange);
    rendition.on('rendered',onLayoutChange);
    rendition.on('relocated',onRelocated);
    rendition.on('selected',onSelected);
    void rendition.display(progressRef.current.epubCfi||undefined).catch(()=>{
     if(active)setError('This EPUB could not be opened. The file may be damaged or use an unsupported feature.');
    });
    cleanup=()=>{
     rendition.off('relocated',onRelocated);
     rendition.off('selected',onSelected);
     rendition.off('relocated',onLayoutChange);
     rendition.off('rendered',onLayoutChange);
     disposers.splice(0).forEach(dispose=>dispose());
     window.removeEventListener('keydown',onWindowKey);
     window.clearTimeout(snapTimer);
     scroller?.removeEventListener('scroll',onScrollSettled);
     window.removeEventListener('resize',onScrollSettled);
     contentDocuments.forEach(contentDocument=>{
      const captureSelection=selectionCaptureHandlers.get(contentDocument);
      if(captureSelection){
       contentDocument.removeEventListener('mouseup',captureSelection);
       contentDocument.removeEventListener('touchend',captureSelection);
      }
      const toggleControls=clickHandlers.get(contentDocument);
      if(toggleControls)contentDocument.removeEventListener('click',toggleControls);
      const onKeyDown=keyHandlers.get(contentDocument);
      if(onKeyDown)contentDocument.removeEventListener('keydown',onKeyDown);
      const onWheel=wheelHandlers.get(contentDocument);
      if(onWheel)contentDocument.removeEventListener('wheel',onWheel);
     });
     rendition.destroy();
     renditionRef.current=null;
     epubLocationsRef.current=null;
     appliedEpubAnnotationsRef.current.clear();
    };
    }catch{
     if(active)setError('This EPUB could not be opened. The file may be damaged or use an unsupported feature.');
    }
   }).catch(()=>{
    if(active)setError('This EPUB could not be opened. The file may be damaged or use an unsupported feature.');
   });
   return()=>{
    active=false;
    cleanup();
   };
  }
 },[book.format,bookFile,readerLayout,saveProgress]);

 useEffect(()=>{
  const rendition=renditionRef.current;
  if(book.format!=='EPUB'||!rendition||!epubRenditionReady)return;
  appliedEpubAnnotationsRef.current.forEach(cfi=>rendition.annotations.remove(cfi,'highlight'));
  appliedEpubAnnotationsRef.current.clear();
  notes.filter((note):note is Note&{epubCfi:string}=>note.kind==='highlight'&&typeof note.epubCfi==='string'&&note.epubCfi.length>0).forEach(note=>{
   const color=highlightPalette.find(item=>item.id===note.color)?.id||'yellow';
   rendition.annotations.remove(note.epubCfi,'highlight');
   rendition.annotations.add('highlight',note.epubCfi,{},undefined,`quietleaf-highlight-${color}`,{
    fill:highlightColor(color),
    'fill-opacity':'0.46',
    'mix-blend-mode':'normal'
   });
   appliedEpubAnnotationsRef.current.add(note.epubCfi);
  });
 },[book.format,epubRenditionReady,notes,readerLayout]);

 useEffect(()=>{
  if(renditionRef.current){
   const palette:Record<string,{color:string;background:string}>={
    light:{color:'#292d29',background:'#ffffff'},
    dark:{color:'#f2f2f2',background:'#050505'},
    'warm-dark':{color:'#f0dfcf',background:'#241c17'},
    sepia:{color:'#4c3d2c',background:'#f0e5cf'},
    night:{color:'#dce5ef',background:'#202b38'}
   };
   const c=palette[readerTheme];
   renditionRef.current.themes.default({
    html:{
     color:`${c.color} !important`,
     background:`${c.background} !important`,
     'touch-action':'pan-y !important'
    },
    body:{
     color:`${c.color} !important`,
     background:`${c.background} !important`,
     'font-size':`${fontSize}px !important`,
     'line-height':'1.65',
     'font-family':'Georgia, serif',
     'user-select':'text !important',
     '-webkit-user-select':'text !important',
     'touch-action':'pan-y !important'
    },
    'body *':{
     color:`${c.color} !important`,
     'user-select':'text !important',
     '-webkit-user-select':'text !important'
    }
   });
  }
 },[fontSize,readerTheme,epubRenditionReady,book.format]);

 useEffect(()=>{
  if(book.format!=='PDF'||!pages)return;
  const progress=pages?Math.min(100,page/pages*100):progressRef.current.progress;
  void saveProgress({position:page,progress,totalPages:pages||progressRef.current.totalPages});
 },[book.format,page,pages,saveProgress]);

 useEffect(()=>{
  if(book.format!=='PDF')return;
  if(!epubInitialPageResolvedRef.current)return;
  const furthestPage=furthestTrackedPageRef.current;
  if(page<=furthestPage)return;
  furthestTrackedPageRef.current=page;
  void saveProgress({pagesRead:progressRef.current.pagesRead+page-furthestPage});
 },[book.format,page,saveProgress]);

 useEffect(()=>{
  if(book.format!=='PDF'||readerLayout!=='scroll'||!pdfReady||!pdfRestoreReady||!pages||!pdfStageRef.current)return;
  const stage=pdfStageRef.current;
  let frame=0;
  let saveTimeout=0;
  let intentTimeout=0;
  let userScrollIntent=false;
  const markUserScrollIntent=()=>{
   userScrollIntent=true;
   window.clearTimeout(intentTimeout);
   intentTimeout=window.setTimeout(()=>{userScrollIntent=false},300);
  };
  const saveCurrentLocation=()=>{
   const location=readPdfLocation(stage);
   if(location)void saveProgress({
    ...location,
    progress:Math.min(100,location.position/pages*100),
    totalPages:pages
   });
  };
  const updateVisiblePage=()=>{
   cancelAnimationFrame(frame);
   frame=requestAnimationFrame(()=>{
    const location=readPdfLocation(stage);
    if(!location)return;
    setPage(location.position);
    setPageInput(String(location.position));
    progressRef.current={...progressRef.current,...location};
    if(userScrollIntent&&controls){
     userScrollIntent=false;
     pendingChromePositionRef.current=location;
     setControls(false);
     setShowSettings(false);
    }
    window.clearTimeout(saveTimeout);
    saveTimeout=window.setTimeout(saveCurrentLocation,400);
   });
  };
  const onPointerDown=(event:PointerEvent)=>{
   if(event.clientX>=stage.getBoundingClientRect().right-18)markUserScrollIntent();
  };
  stage.addEventListener('wheel',markUserScrollIntent,{passive:true});
  stage.addEventListener('touchmove',markUserScrollIntent,{passive:true});
  stage.addEventListener('pointerdown',onPointerDown);
  stage.addEventListener('scroll',updateVisiblePage,{passive:true});
  updateVisiblePage();
  return()=>{
   stage.removeEventListener('wheel',markUserScrollIntent);
   stage.removeEventListener('touchmove',markUserScrollIntent);
   stage.removeEventListener('pointerdown',onPointerDown);
   stage.removeEventListener('scroll',updateVisiblePage);
   cancelAnimationFrame(frame);
   window.clearTimeout(intentTimeout);
   window.clearTimeout(saveTimeout);
   saveCurrentLocation();
  };
 },[book.format,readerLayout,pages,pdfReady,pdfRestoreReady,controls,saveProgress]);

 useEffect(()=>{
  if(book.format!=='PDF'||readerLayout!=='scroll'||!pdfReady||!pdfRestoreReady||!pages||restoredScrollRef.current)return;
  const stage=pdfStageRef.current;
  if(stage&&scrollToPdfLocation(stage,{
   position:Math.max(1,Math.min(book.position||1,pages)),
   scrollOffset:book.scrollOffset||0
  })){
   restoredScrollRef.current=true;
  }
 },[book.format,book.position,book.scrollOffset,pages,pdfReady,pdfRestoreReady,readerLayout]);

 useLayoutEffect(()=>{
  const location=pendingChromePositionRef.current;
  if(!location||book.format!=='PDF'||readerLayout!=='scroll')return;
  pendingChromePositionRef.current=null;
  if(pdfStageRef.current)scrollToPdfLocation(pdfStageRef.current,location);
 },[book.format,controls,readerLayout]);

 useLayoutEffect(()=>{
  const layer=pdfZoomLayerRef.current;
  if(layer)layer.style.transform='';
  const location=pendingZoomAnchorRef.current;
  if(!location||book.format!=='PDF'||readerLayout!=='scroll')return;
  const frame=requestAnimationFrame(()=>{
   if(pdfStageRef.current)scrollToPdfZoomAnchor(pdfStageRef.current,location);
   pendingZoomAnchorRef.current=null;
  });
  return()=>cancelAnimationFrame(frame);
 },[book.format,readerLayout,zoom]);

 function toggleReaderControls(){
  if(book.format==='PDF'&&readerLayout==='scroll'&&pdfStageRef.current){
   pendingChromePositionRef.current=readPdfLocation(pdfStageRef.current);
  }
  if(controls)setShowSettings(false);
  setControls(value=>!value);
 }

 function clearPendingSelection(){
  pendingSelectionRef.current=null;
  setPendingSelection(null);
  selectedTextRef.current?.removeAllRanges();
  selectedTextRef.current=null;
 }

 function epubPageDelta(rendition:any):number{
  const delta=rendition?.manager?.layout?.delta;
  if(typeof delta==='number'&&delta>0)return delta;
  return rendition?.manager?.container?.clientWidth||0;
 }

 function turnEpub(direction:'next'|'prev'){
  const rendition=renditionRef.current;
  const scroller=rendition?.manager?.container as HTMLElement|undefined;
  if(!rendition||!scroller)return;
  const max=scroller.scrollWidth-scroller.clientWidth;
  if(direction==='prev'&&((epubBoundsRef.current.atStart||epubProgressRef.current<=0.1)&&scroller.scrollLeft<=2))return;
  if(direction==='next'&&((epubBoundsRef.current.atEnd||epubProgressRef.current>=99.9)&&scroller.scrollLeft>=max-2))return;
  clearPendingSelection();
  setShowSettings(false);
  setControls(true);
  const delta=epubPageDelta(rendition);
  if(!delta)return;
  // Always move from the nearest page boundary by exactly one page, so a
  // half-scrolled position never produces a half-visible page.
  const index=Math.round(scroller.scrollLeft/delta)+(direction==='next'?1:-1);
  const target=Math.max(0,Math.min(max,index*delta));
  if(Math.abs(target-scroller.scrollLeft)<2){
   // Edge of the loaded sections: let epub.js load the neighbouring chapter.
   void Promise.resolve(rendition[direction]()).catch(()=>setError('This EPUB page could not be turned. Please try again.'));
   return;
  }
  scroller.scrollTo({left:target,behavior:'smooth'});
 }

 function setReadingScale(value:number,anchor?:{clientX:number;clientY:number}){
  if(book.format==='PDF'){
   if(readerLayout==='scroll'&&pdfStageRef.current){
    const stage=pdfStageRef.current;
    const defaultX=stage.getBoundingClientRect().left+stage.clientWidth/2;
    const defaultY=readingAnchorY(stage);
    pendingZoomAnchorRef.current=readPdfZoomAnchor(stage,anchor?.clientX??defaultX,anchor?.clientY??defaultY);
   }
   setZoom(Math.max(50,Math.min(300,Math.round(value/10)*10)));
  }else{
   setFontSize(Math.max(12,Math.min(32,value)));
  }
 }

 function handleReaderTap(event?:ReactMouseEvent<HTMLDivElement>){
  if(book.format==='PDF'&&Date.now()-lastPageSwipeAtRef.current<400)return;
  if(book.format==='EPUB'&&pendingSelectionRef.current){
   clearPendingSelection();
   return;
  }
  if(window.getSelection()?.toString().trim())return;
  if(Date.now()-lastPinchEndRef.current<500)return;
  const now=Date.now();
  if(now-lastTapRef.current<=350){
   lastTapRef.current=0;
   // Double-tap zoom is a PDF gesture. On EPUB it unexpectedly changed the
   // font size when users tapped near the bottom of the reading area.
   if(book.format==='PDF')setReadingScale(zoom>100?100:200,event?{clientX:event.clientX,clientY:event.clientY}:undefined);
   setControls(true);
   setShowSettings(false);
   return;
  }
  lastTapRef.current=now;
  toggleReaderControls();
 }
 readingTapHandlerRef.current=handleReaderTap;

 function goToPage(value:string){
  if(!/^\d+$/.test(value))return;
  const target=Math.min(Math.max(1,Number(value)),pages||Number.MAX_SAFE_INTEGER);
  setPage(target);
  pageRef.current=target;
  setPageInput(String(target));
  if(book.format==='PDF'&&readerLayout==='scroll'){
   const stage=pdfStageRef.current;
   if(stage)scrollToPdfLocation(stage,{position:target,scrollOffset:0});
  }else if(book.format==='EPUB'){
   const cfi=epubLocationsRef.current?.cfiFromLocation(target-1);
   const rendition=renditionRef.current;
   if(cfi&&rendition){clearPendingSelection();void Promise.resolve(rendition.display(cfi)).catch(()=>setError('This EPUB location could not be opened. Please try another page.'));}
  }
 }

 function turnPdfPage(direction:'next'|'prev'){
  if(book.format!=='PDF'||!pages)return;
  const delta=direction==='next'?1:-1;
  const target=Math.min(pages,Math.max(1,pageRef.current+delta));
  pageRef.current=target;
  setPage(target);
  setPageInput(String(target));
 }

 async function setLayout(layout:'scroll'|'pages'){
  setReaderLayout(layout);
  const settingKey=book.format==='EPUB'?'epubLayout':'readerLayout';
  await db.setSetting(settingKey,layout);
 }

 async function closeReader(){
  const location=pdfStageRef.current?readPdfLocation(pdfStageRef.current):null;
  if(!await saveProgress(location||{}))return;
  onClose();
 }

 async function saveHighlight(color:HighlightColor,withComment:boolean){
  if(!pendingSelection)return;
  if(book.format==='EPUB'&&!pendingSelection.epubCfi){
   setSaveError('The selected EPUB passage could not be located. Please select it again.');
   return;
  }
  const note:Note={
   id:crypto.randomUUID(),
   bookId:book.id,
   kind:'highlight',
   label:pendingSelection.label,
   text:withComment?noteText.trim():'',
   position:pendingSelection.position,
   color,
   scope:'page',
   startOffset:pendingSelection.startOffset,
   endOffset:pendingSelection.endOffset,
   epubCfi:pendingSelection.epubCfi||null,
   createdAt:Date.now()
  };
  try{
   await db.putNote(note);
   setNotes(current=>[...current,note]);
   pendingSelectionRef.current=null;
   setPendingSelection(null);
   setNoteText('');
   setShowNote(false);
   setSaveError('');
   selectedTextRef.current?.removeAllRanges();
   selectedTextRef.current=null;
  }catch{
   setSaveError('The highlight could not be saved. Check available browser storage.');
  }
 }

 async function addNote(){
  if(noteKind==='highlight'){
   await saveHighlight(selectedColor,true);
   return;
  }
  if(noteKind==='note'&&!noteText.trim())return;
  const n:Note={
   id:crypto.randomUUID(),
   bookId:book.id,
   kind:noteKind,
   label:noteKind==='bookmark'?`Page ${page}`:`Page ${page} note`,
   text:noteText,
   position:page,
   scope:'page',
   epubCfi:progressRef.current.epubCfi,
   createdAt:Date.now()
  };
  try{
   await db.putNote(n);
   setNotes(current=>[...current,n]);
   setNoteText('');
   setShowNote(false);
   setSaveError('');
  }catch{
   setSaveError('The note could not be saved. Check available browser storage.');
  }
 }

 const readerBarsVisible=book.format==='EPUB'||controls||!!pendingSelection;

 function renderPdfPage(pageNumber:number,isVisible=true){
  const ratio=pdfPageRatios[pageNumber]||0.707;
  const pageModeWidth=readerLayout==='pages'
   ?Math.min(pdfAvailableWidth,960,Math.max(240,(window.innerHeight-150)*ratio))*1.08
   :Math.min(pdfAvailableWidth,960);
  const width=Math.round(pageModeWidth*zoom/100);
  // Keep the layout box in the same coordinate space as the rendered canvas.
  // Intrinsic PDF dimensions here caused the wrapper to jump after page 1 loaded.
  const dimensions={width,height:Math.round(width/ratio)};
  const devicePixelRatio=Math.min(window.devicePixelRatio||1,3);
  const updateDimensions=({width:pageWidth,height:pageHeight,rotate}:{width:number;height:number;rotate:number})=>updatePdfPageDimensions(pageNumber,pageWidth,pageHeight,rotate);
  return <div className="pdf-page-wrap" data-page={pageNumber} key={pageNumber} style={dimensions}>{isVisible&&<Page pageNumber={pageNumber} width={width} devicePixelRatio={devicePixelRatio} renderTextLayer renderAnnotationLayer onLoadSuccess={page=>{markPdfPageLoaded(pageNumber);updateDimensions(page)}} onRenderSuccess={updateDimensions} onGetTextSuccess={({items})=>updatePdfPageText(pageNumber,items.some(item=>'str'in item&&item.str.trim().length>0))} onRenderTextLayerSuccess={applyPdfHighlights}/>}</div>;
 }

 return <div className={`reader-shell reader-${readerTheme} ${readerBarsVisible?'':'reader-controls-hidden'} ${transition==='push'?'screen-enter-push':''}`}>
  <header className="reader-top">
   <button className="reader-back" aria-label="Back to library" onClick={()=>void closeReader()}><ChevronLeft/><span>Library</span></button>
   <div className="reader-title"><strong>{book.title}</strong><small>{book.author||book.format}</small></div>
   <div className="reader-actions">
    <button className="icon-button" aria-label="Bookmark this page" onClick={()=>{setNoteKind('bookmark');setNoteText('');setShowNote(true)}} title="Bookmark"><Bookmark/></button>
    <button className="icon-button" aria-label="Add a note to this page" onClick={()=>{setNoteKind('note');setNoteText('');setShowNote(true)}} title="Add page note"><StickyNote/></button>
    <button className="icon-button" onClick={()=>setShowSettings(!showSettings)} title="Reading settings"><Settings/></button>
   </div>
  </header>
  {showSettings&&<div className="reader-settings">
   <div className="reader-setting-head"><strong>Reading settings</strong><button className="icon-button" onClick={()=>setShowSettings(false)}>×</button></div>
   <div className="theme-options">{(['light','dark','warm-dark','sepia','night'] as const).map(v=><button key={v} className={`theme-choice ${v} ${readerTheme===v?'selected':''}`} onClick={()=>{setReaderTheme(v);setReaderThemeLinked(false);void db.setSetting('readerTheme',v);void db.setSetting('readerThemeLinked',false)}} title={v==='warm-dark'?'Warm dark':v}>{readerTheme===v&&<Check size={14}/>}</button>)}</div>
   {book.format==="PDF"&&<div className="layout-controls" aria-label="Reading layout">
    <button className={readerLayout==='scroll'?'selected':''} onClick={()=>setLayout('scroll')}>Scroll</button>
    <button className={readerLayout==='pages'?'selected':''} onClick={()=>setLayout('pages')}>Page</button>
   </div>}
   <div className="zoom-settings">
    <div className="zoom-settings-head"><strong>{book.format==='PDF'?'Page zoom':'Text size'}</strong><span>{book.format==='PDF'?`${zoom}%`:`${fontSize}px`}</span></div>
    <div className="zoom-settings-control">
     <button type="button" aria-label={book.format==='PDF'?'Zoom out':'Decrease text size'} onClick={()=>setReadingScale(book.format==='PDF'?zoom-10:fontSize-1)}><Minus/></button>
     <input aria-label={book.format==='PDF'?'Page zoom':'EPUB text size'} type="range" min={book.format==='PDF'?50:12} max={book.format==='PDF'?300:32} step={book.format==='PDF'?10:1} value={book.format==='PDF'?zoom:fontSize} onChange={event=>setReadingScale(Number(event.target.value))}/>
     <button type="button" aria-label={book.format==='PDF'?'Zoom in':'Increase text size'} onClick={()=>setReadingScale(book.format==='PDF'?zoom+10:fontSize+1)}><Plus/></button>
    </div>
    <button type="button" className="zoom-reset" onClick={()=>setReadingScale(book.format==='PDF'?100:18)}>Reset</button>
    <small className="zoom-hint">{book.format==='PDF'?'Pinch or double-tap the page to zoom.':'Double-tap the page to adjust text size.'}</small>
   </div>
  </div>}
  {pendingSelection&&<div className="selection-toolbar" aria-label="Highlight selected passage">
   <span>Highlight</span>
   <div className="highlight-swatches">{highlightPalette.map(color=><button type="button" key={color.id} aria-label={`Highlight ${color.label}`} title={color.label} style={{'--highlight-color':color.color} as CSSProperties&{'--highlight-color':string}} onClick={()=>void saveHighlight(color.id,false)}/>)}</div>
   <button type="button" className="selection-comment" onClick={()=>{setSelectedColor('yellow');setNoteKind('highlight');setNoteText('');setShowNote(true)}}><MessageSquare size={14}/> Add note</button>
   <button type="button" className="selection-dismiss" aria-label="Dismiss selection" onClick={clearPendingSelection}><X size={15}/></button>
  </div>}
  {saveError&&<div className="reader-save-warning" role="status">{saveError}</div>}
  {error?<div className="reader-error">{error}</div>:book.format==='PDF'?<div className={`pdf-stage ${readerLayout==='scroll'?'scroll-mode':'page-mode'}`} ref={pdfStageRef} onMouseUp={capturePdfSelection} onTouchEnd={capturePdfSelectionAfterTouch} onClick={handleReaderTap}>
   {bookFile?<Document file={bookFile} onLoadSuccess={({numPages})=>{setPdfRestoreReady(false);setPdfReady(true);setPages(numPages);setPdfPagesWithoutText(new Set());setPdfPageRatios({});setPdfPageDimensions({});setPage(current=>Math.min(Math.max(1,current),numPages));setVisiblePdfPages(new Set([Math.min(Math.max(1,book.position||1),numPages)]))}} onLoadError={()=>setError('Unable to read this PDF. It may be corrupted or password protected.')} loading={<div className="reader-loading">Opening your book…</div>}>
    <div className="pdf-zoom-layer" ref={pdfZoomLayerRef}>
     {readerLayout==='scroll'&&pages>0?Array.from({length:pages},(_,i)=>renderPdfPage(i+1,visiblePdfPages.has(i+1))):renderPdfPage(Math.min(Math.max(1,page),pages||1))}
    </div>
   </Document>:<div className="reader-loading">Opening your book…</div>}
   {pdfPagesWithoutText.has(page)&&<div className="pdf-text-unavailable" role="status">No selectable text on this page. Offline OCR for image-only pages is not currently supported.</div>}
  </div>:<div className="epub-stage epub-horizontal" id="epub-view" ref={epubRef} onClick={handleReaderTap}>{!bookFile&&<div className="reader-loading">Opening your book…</div>}</div>}
  {readerBarsVisible&&<footer className="reader-bottom" onClick={event=>event.stopPropagation()} onTouchStart={event=>event.stopPropagation()} onTouchMove={event=>event.stopPropagation()} onTouchEnd={event=>event.stopPropagation()}>
   {book.format==='PDF'?<>
    {readerLayout==='pages'&&<button className="icon-button" disabled={page<=1} onClick={()=>turnPdfPage('prev')}><ChevronLeft/></button>}
    <span>Page <input aria-label="Page number" type="number" min="1" max={pages||undefined} value={pageInput} onChange={e=>setPageInput(e.target.value)} onBlur={()=>goToPage(pageInput)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();goToPage(pageInput);e.currentTarget.blur()}}}/> of {pages||'—'}</span>
    {readerLayout==='pages'&&<button className="icon-button" disabled={!!pages&&page>=pages} onClick={()=>turnPdfPage('next')}><ChevronRight/></button>}
   </>:<>
     <button className="icon-button" aria-label="Previous page" disabled={epubBounds.atStart||epubProgress<=0.1} onClick={()=>turnEpub('prev')}><ChevronLeft/></button>
     <span>{Math.round(epubProgress)}% read</span>
     <button className="icon-button" aria-label="Next page" disabled={epubBounds.atEnd||epubProgress>=99.9} onClick={()=>turnEpub('next')}><ChevronRight/></button>
   </>}
  </footer>}
  {showNote&&<div className="modal-backdrop" onClick={()=>setShowNote(false)}><div className="note-modal" onClick={e=>e.stopPropagation()}>
   <div className="modal-title"><strong>{noteKind==='bookmark'?'Save bookmark':noteKind==='highlight'?'Comment on highlight':'Add a page note'}</strong><button className="icon-button" aria-label="Close note dialog" onClick={()=>setShowNote(false)}>×</button></div>
   <p className="muted">{book.title} · Page/location {pendingSelection?.position||page}</p>
   {noteKind==='highlight'&&pendingSelection&&<blockquote className="selected-quote">{pendingSelection.label}</blockquote>}
   <textarea placeholder={noteKind==='bookmark'?'Add a thought (optional for bookmarks)…':noteKind==='highlight'?'Add a note about this passage…':'Write a note about this page…'} value={noteText} onChange={e=>setNoteText(e.target.value)}/>
   <button className="primary" onClick={()=>void addNote()}><Check size={16}/> Save {noteKind==='bookmark'?'bookmark':noteKind==='highlight'?'highlight and note':'note'}</button>
  </div></div>}
 </div>;
}
