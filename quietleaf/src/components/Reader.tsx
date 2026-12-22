import {useCallback,useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type MouseEvent as ReactMouseEvent,type PointerEvent as ReactPointerEvent} from 'react';
import {Bookmark,ChevronLeft,ChevronRight,Minus,Plus,Settings,Check,StickyNote,MessageSquare,PenLine,X} from 'lucide-react';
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
import {animateEpubTurn,createEpubTurnSurface,findEpubPage,type EpubPageReference,type EpubTurnDirection,type EpubTurnSurface} from '../lib/epub-page-turn';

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
type EpubLocationRef={sectionIndex:number;page:number;total:number};
type EpubPointerGesture={
 pointerId:number;
 pointerType:string;
 contentDocument:Document;
 captureTarget:HTMLElement;
 allowExistingSelection:boolean;
 highlightModeStart:boolean;
 edgeSwipe:boolean;
 startX:number;
 startY:number;
 currentX:number;
 currentY:number;
 startedAt:number;
 direction:EpubTurnDirection|null;
 active:boolean;
 released:boolean;
 cancelled:boolean;
 finishing:boolean;
 preparationFailed:boolean;
 progress:number;
 surface:EpubTurnSurface|null;
};
type EpubTapStart={pointerId:number;x:number;y:number;startedAt:number};
type EpubSelectionStyle={
 rootUserSelect:string;
 rootWebkitUserSelect:string;
 bodyUserSelect:string;
 bodyWebkitUserSelect:string;
};

type HighlightRegistry={set:(name:string,value:unknown)=>void;delete:(name:string)=>boolean};
type HighlightConstructor=new(...ranges:Range[])=>unknown;
const epubSelectionStyles=new WeakMap<Document,EpubSelectionStyle>();

function setEpubTextSelection(contentDocument:Document,enabled:boolean){
 const root=contentDocument.documentElement;
 const body=contentDocument.body;
 if(!enabled){
  if(!epubSelectionStyles.has(contentDocument)){
   epubSelectionStyles.set(contentDocument,{
    rootUserSelect:root.style.userSelect,
    rootWebkitUserSelect:root.style.getPropertyValue('-webkit-user-select'),
    bodyUserSelect:body?.style.userSelect||'',
    bodyWebkitUserSelect:body?.style.getPropertyValue('-webkit-user-select')||''
   });
  }
  root.style.userSelect='none';
  root.style.setProperty('-webkit-user-select','none');
  if(body){
   body.style.userSelect='none';
   body.style.setProperty('-webkit-user-select','none');
  }
  return;
 }
 const previous=epubSelectionStyles.get(contentDocument);
 if(!previous)return;
 root.style.userSelect=previous.rootUserSelect;
 root.style.setProperty('-webkit-user-select',previous.rootWebkitUserSelect);
 if(body){
  body.style.userSelect=previous.bodyUserSelect;
  body.style.setProperty('-webkit-user-select',previous.bodyWebkitUserSelect);
 }
 epubSelectionStyles.delete(contentDocument);
}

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
 const [epubBounds,setEpubBounds]=useState({atStart:true,atEnd:false});
 const epubBoundsRef=useRef({atStart:true,atEnd:false});
 const [epubTurning,setEpubTurning]=useState(false);
 const epubTurningRef=useRef(false);
 const epubLocationRef=useRef<EpubLocationRef|null>(null);
 const epubTurnSurfaceRef=useRef<EpubTurnSurface|null>(null);
 const epubPointerRef=useRef<EpubPointerGesture|null>(null);
 const epubTapStartRef=useRef<EpubTapStart|null>(null);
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
 const [preselectedHighlightColor,setPreselectedHighlightColor]=useState<HighlightColor|null>(null);
 const [waitingForHighlightNote,setWaitingForHighlightNote]=useState(false);
 const [highlightMode,setHighlightMode]=useState(false);
 const highlightModeRef=useRef(highlightMode);
 highlightModeRef.current=highlightMode;
 const [error,setError]=useState('');
 const [saveError,setSaveError]=useState('');
 const epubRef=useRef<HTMLDivElement>(null);
 const epubTurnLayerRef=useRef<HTMLDivElement>(null);
 const pdfStageRef=useRef<HTMLDivElement>(null);
 const pdfZoomLayerRef=useRef<HTMLDivElement>(null);
 const renditionRef=useRef<any>(null);
 const epubContentsRef=useRef(new WeakMap<Document,any>());
 const epubLocationsRef=useRef<any>(null);
 const selectedTextRef=useRef<Selection|null>(null);
 const pendingSelectionRef=useRef<PendingSelection|null>(null);
 const queuedHighlightColorRef=useRef<HighlightColor|null>(null);
 const queuedHighlightNoteRef=useRef(false);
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
  const supportsHighlights=!!registry&&!!HighlightClass;
  if(registry)for(const color of highlightPalette)registry.delete(`quietleaf-highlight-${color.id}`);
  const rangesByColor=new Map<HighlightColor,Range[]>();
  const wrappers=document.querySelectorAll<HTMLElement>('.reader-shell .pdf-page-wrap');
  wrappers.forEach(wrapper=>{
   wrapper.querySelector('.pdf-highlight-fallback')?.remove();
   const pageNumber=Number(wrapper.dataset.page);
   const textLayer=wrapper.querySelector<HTMLElement>('.textLayer');
   if(!textLayer)return;
   const pageRect=wrapper.getBoundingClientRect();
   const scaleX=wrapper.offsetWidth/(pageRect.width||1);
   const scaleY=wrapper.offsetHeight/(pageRect.height||1);
   const fallbackLayer=supportsHighlights?null:document.createElement('div');
   if(fallbackLayer){
    fallbackLayer.className='pdf-highlight-fallback';
    fallbackLayer.setAttribute('aria-hidden','true');
   }
   notes.filter(note=>note.kind==='highlight'&&note.position===pageNumber&&note.startOffset!==undefined&&note.endOffset!==undefined).forEach(note=>{
    const range=rangeAtTextOffsets(textLayer,note.startOffset!,note.endOffset!);
    if(!range)return;
    const color=highlightPalette.find(item=>item.id===note.color)?.id||'yellow';
    const colorRanges=rangesByColor.get(color)||[];
    colorRanges.push(range);
    rangesByColor.set(color,colorRanges);
    if(!fallbackLayer)return;
    const fill=highlightColor(color);
    for(const rect of Array.from(range.getClientRects())){
     const mark=document.createElement('span');
     mark.className='pdf-highlight-fallback-mark';
     mark.style.left=`${(rect.left-pageRect.left)*scaleX}px`;
     mark.style.top=`${(rect.top-pageRect.top)*scaleY}px`;
     mark.style.width=`${rect.width*scaleX}px`;
     mark.style.height=`${rect.height*scaleY}px`;
     mark.style.backgroundColor=fill;
     fallbackLayer.appendChild(mark);
    }
   });
   if(fallbackLayer?.childElementCount)wrapper.appendChild(fallbackLayer);
  });
  if(supportsHighlights){
   rangesByColor.forEach((ranges,color)=>registry.set(`quietleaf-highlight-${color}`,new HighlightClass(...ranges)));
  }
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
  const pending={
   label:selection.toString().trim(),
   position:Number(wrapper.dataset.page)||page,
   startOffset,
   endOffset
  };
  pendingSelectionRef.current=pending;
  setPendingSelection(pending);
  if(queuedHighlightNoteRef.current){
   queuedHighlightNoteRef.current=false;
   setWaitingForHighlightNote(false);
   setNoteKind('highlight');
   setNoteText('');
   setShowNote(true);
  }else if(queuedHighlightColorRef.current){
   const color=queuedHighlightColorRef.current;
   queuedHighlightColorRef.current=null;
   setPreselectedHighlightColor(null);
   void saveHighlight(color,false,pending);
   return;
  }
  setControls(true);
 }

 function capturePdfSelectionAfterTouch(){
  window.setTimeout(capturePdfSelection,50);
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
   epubBoundsRef.current={atStart:true,atEnd:false};
   epubLocationRef.current=null;
   setEpubBounds({atStart:true,atEnd:false});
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
    const touchGestureHandlers=new Map<Document,{end:(event:TouchEvent)=>void;cancel:(event:TouchEvent)=>void}>();
    const selectionCaptureHandlers=new Map<Document,()=>void>();
    const keyHandlers=new Map<Document,(event:KeyboardEvent)=>void>();
    const wheelHandlers=new Map<Document,(event:WheelEvent)=>void>();
    const pointerHandlers=new Map<Document,{down:(event:PointerEvent)=>void;move:(event:PointerEvent)=>void;up:(event:PointerEvent)=>void;cancel:(event:PointerEvent)=>void;mouseUp:(event:MouseEvent)=>void}>();
    const stagePointerDown=(event:PointerEvent)=>{
     if(event.pointerType!=='mouse')return;
     if((event.target as Element|null)?.closest('.epub-tap-barrier'))return;
     const contentDocument=getEpubPageContentDocument();
     if(!contentDocument)return;
     if(handleEpubPointerDown(event,contentDocument,epubElement.ownerDocument.documentElement,highlightModeRef.current,highlightModeRef.current)){
      setEpubTextSelection(contentDocument,false);
     }
    };
    const documentPointerMove=(event:PointerEvent)=>handleEpubPointerMove(event);
    const documentPointerUp=(event:PointerEvent)=>{
     const gesture=epubPointerRef.current;
     handleEpubPointerUp(event);
     if(gesture)setEpubTextSelection(gesture.contentDocument,true);
    };
    const documentPointerCancel=(event:PointerEvent)=>{
     const gesture=epubPointerRef.current;
     handleEpubPointerCancel(event);
     if(gesture)setEpubTextSelection(gesture.contentDocument,true);
    };
    const documentMouseUp=(event:MouseEvent)=>{
     const gesture=epubPointerRef.current;
     if(gesture?.pointerType==='mouse'&&gesture.active)finishEpubPointerAt(event.clientX,event.clientY);
    };
    epubElement.addEventListener('pointerdown',stagePointerDown);
    epubElement.ownerDocument.addEventListener('pointermove',documentPointerMove,{passive:false});
    epubElement.ownerDocument.addEventListener('pointerup',documentPointerUp);
    epubElement.ownerDocument.addEventListener('pointercancel',documentPointerCancel);
    epubElement.ownerDocument.addEventListener('mouseup',documentMouseUp);
    rendition.hooks.content.register((contents:any)=>{
     const contentDocument=contents.document as Document;
     epubContentsRef.current.set(contentDocument,contents);
     const onTouchEnd=(event:TouchEvent)=>{
      const activeGesture=epubPointerRef.current;
      const endedTouch=event.changedTouches[0];
      if(!activeGesture?.active)return;
      if(endedTouch)finishEpubPointerAt(endedTouch.clientX,endedTouch.clientY);
      else finishEpubPointerAt(activeGesture.currentX,activeGesture.currentY);
      setEpubTextSelection(contentDocument,true);
     };
     const onTouchCancel=(event:TouchEvent)=>{
      const activeGesture=epubPointerRef.current;
      const cancelledTouch=event.changedTouches[0];
      if(activeGesture?.active){
       if(cancelledTouch)finishEpubPointerAt(cancelledTouch.clientX,cancelledTouch.clientY,true);
       else finishEpubPointerAt(activeGesture.currentX,activeGesture.currentY,true);
       setEpubTextSelection(contentDocument,true);
      }
     };
     // Keep keyboard page navigation available inside EPUB content.
     const onKeyDown=(event:KeyboardEvent)=>{
      if(event.key==='ArrowRight'||event.key==='PageDown'){event.preventDefault();turnEpub('next');}
      else if(event.key==='ArrowLeft'||event.key==='PageUp'){event.preventDefault();turnEpub('prev');}
     };
     const onWheel=(event:WheelEvent)=>{
      const delta=Math.abs(event.deltaX)>Math.abs(event.deltaY)?event.deltaX:event.deltaY;
      if(!delta)return;
      event.preventDefault();
      turnEpub(delta>0?'next':'prev');
     };
     const onPointerDown=(event:PointerEvent)=>{
      const allowHighlightMode=highlightModeRef.current&&event.pointerType==='mouse';
      if(handleEpubPointerDown(event,contentDocument,contentDocument.documentElement,allowHighlightMode)&&!highlightModeRef.current){
       setEpubTextSelection(contentDocument,false);
      }
     };
     const onPointerMove=(event:PointerEvent)=>handleEpubPointerMove(event);
     const onPointerUp=(event:PointerEvent)=>{
      handleEpubPointerUp(event);
      setEpubTextSelection(contentDocument,true);
     };
     const onPointerCancel=(event:PointerEvent)=>{
      handleEpubPointerCancel(event);
      setEpubTextSelection(contentDocument,true);
     };
     const onMouseUp=(event:MouseEvent)=>{
      const gesture=epubPointerRef.current;
      if(gesture?.pointerType==='mouse'&&gesture.active)finishEpubPointerAt(event.clientX,event.clientY);
      setEpubTextSelection(contentDocument,true);
     };
     contentDocument.addEventListener('touchend',onTouchEnd,{passive:true});
     contentDocument.addEventListener('touchcancel',onTouchCancel,{passive:true});
     contentDocument.addEventListener('keydown',onKeyDown);
     contentDocument.addEventListener('wheel',onWheel,{passive:false});
     contentDocument.addEventListener('pointerdown',onPointerDown);
     contentDocument.addEventListener('pointermove',onPointerMove,{passive:false});
     contentDocument.addEventListener('pointerup',onPointerUp);
     contentDocument.addEventListener('pointercancel',onPointerCancel);
     contentDocument.addEventListener('mouseup',onMouseUp);
     const touchAction=highlightModeRef.current?'auto':'none';
     contentDocument.documentElement.style.touchAction=touchAction;
     if(contentDocument.body)contentDocument.body.style.touchAction=touchAction;
     let selectionTimer=0;
     const captureSelection=()=>{
      if(!highlightModeRef.current)return;
      window.clearTimeout(selectionTimer);
      selectionTimer=window.setTimeout(()=>{
       if(!active||!highlightModeRef.current)return;
       const selection=contentDocument.getSelection();
       if(!selection||selection.isCollapsed||!selection.toString().trim())return;
       try{
        const cfi=(contents as any).cfiFromRange(selection.getRangeAt(0));
        if(cfi)onSelected(cfi,contents);
       }catch{/* Selection can be transient while the browser updates its range. */}
      },50);
     };
     contentDocument.addEventListener('mouseup',captureSelection);
     contentDocument.addEventListener('touchend',captureSelection,{passive:true});
     contentDocument.addEventListener('selectionchange',captureSelection);
     selectionCaptureHandlers.set(contentDocument,captureSelection);
     contentDocuments.push(contentDocument);
     touchGestureHandlers.set(contentDocument,{end:onTouchEnd,cancel:onTouchCancel});
     keyHandlers.set(contentDocument,onKeyDown);
     wheelHandlers.set(contentDocument,onWheel);
     pointerHandlers.set(contentDocument,{down:onPointerDown,move:onPointerMove,up:onPointerUp,cancel:onPointerCancel,mouseUp:onMouseUp});
    });
    const onSelected=(epubCfi:string,contents:any)=>{
     if(!active||!highlightModeRef.current||!epubCfi)return;
     const contentDocument=contents.document as Document;
     const selection=contentDocument.getSelection();
     if(!selection||selection.isCollapsed||!selection.toString().trim())return;
     if(pendingSelectionRef.current?.epubCfi===epubCfi)return;
     selectedTextRef.current=selection;
     const pending={
      label:selection.toString().trim(),
      position:progressRef.current.position||1,
      epubCfi
     };
     pendingSelectionRef.current=pending;
     setPendingSelection(pending);
     if(queuedHighlightNoteRef.current){
      queuedHighlightNoteRef.current=false;
      setWaitingForHighlightNote(false);
      setNoteKind('highlight');
      setNoteText('');
      setShowNote(true);
     }else if(queuedHighlightColorRef.current){
      const color=queuedHighlightColorRef.current;
      queuedHighlightColorRef.current=null;
      setPreselectedHighlightColor(null);
      void saveHighlight(color,false,pending);
      return;
     }
     setControls(true);
     setShowSettings(false);
    };
    const onRelocated=(location:any)=>{
     if(!active)return;
     const current=location.start;
     const displayed=current.displayed;
     epubLocationRef.current={
      sectionIndex:current.index,
      page:displayed?.page||1,
      total:displayed?.total||1
     };
     const progress=Math.max(0,Math.min(100,(current.percentage||0)*100));
     const locations=epubLocationsRef.current;
     const totalLocations=locations?.length()||pages;
     const locationIndex=locations&&current.cfi?locations.locationFromCfi(current.cfi):-1;
     const bounds={
      atStart:!!location.atStart||(current.index===epubBook.spine.first()?.index&&displayed?.page===1)||locationIndex===0,
      atEnd:!!location.atEnd||(current.index===epubBook.spine.last()?.index&&typeof displayed?.page==='number'&&displayed.page>=displayed.total)||(totalLocations>0&&locationIndex===totalLocations-1)
     };
     epubBoundsRef.current=bounds;
     setEpubBounds(bounds);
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
    rendition.on('relocated',onRelocated);
    rendition.on('selected',onSelected);
    void rendition.display(progressRef.current.epubCfi||undefined).catch(()=>{
     if(active)setError('This EPUB could not be opened. The file may be damaged or use an unsupported feature.');
    });
    cleanup=()=>{
     rendition.off('relocated',onRelocated);
     rendition.off('selected',onSelected);
     window.removeEventListener('keydown',onWindowKey);
     epubElement.removeEventListener('pointerdown',stagePointerDown);
     epubElement.ownerDocument.removeEventListener('pointermove',documentPointerMove);
     epubElement.ownerDocument.removeEventListener('pointerup',documentPointerUp);
     epubElement.ownerDocument.removeEventListener('pointercancel',documentPointerCancel);
     epubElement.ownerDocument.removeEventListener('mouseup',documentMouseUp);
     contentDocuments.forEach(contentDocument=>{
      const captureSelection=selectionCaptureHandlers.get(contentDocument);
      if(captureSelection){
       contentDocument.removeEventListener('mouseup',captureSelection);
       contentDocument.removeEventListener('touchend',captureSelection);
       contentDocument.removeEventListener('selectionchange',captureSelection);
      }
      const touchGesture=touchGestureHandlers.get(contentDocument);
      if(touchGesture){
       contentDocument.removeEventListener('touchend',touchGesture.end);
       contentDocument.removeEventListener('touchcancel',touchGesture.cancel);
      }
      const onKeyDown=keyHandlers.get(contentDocument);
      if(onKeyDown)contentDocument.removeEventListener('keydown',onKeyDown);
      const onWheel=wheelHandlers.get(contentDocument);
      if(onWheel)contentDocument.removeEventListener('wheel',onWheel);
      const pointerEvents=pointerHandlers.get(contentDocument);
      if(pointerEvents){
       contentDocument.removeEventListener('pointerdown',pointerEvents.down);
       contentDocument.removeEventListener('pointermove',pointerEvents.move);
       contentDocument.removeEventListener('pointerup',pointerEvents.up);
       contentDocument.removeEventListener('pointercancel',pointerEvents.cancel);
       contentDocument.removeEventListener('mouseup',pointerEvents.mouseUp);
      }
     });
     epubPointerRef.current?.surface?.destroy();
     epubPointerRef.current=null;
     epubTurnSurfaceRef.current?.destroy();
     epubTurnSurfaceRef.current=null;
     epubTurningRef.current=false;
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
    'fill-opacity':'0.34',
    'mix-blend-mode':'normal'
   });
   appliedEpubAnnotationsRef.current.add(note.epubCfi);
  });
 },[book.format,epubRenditionReady,notes,readerLayout]);

 useEffect(()=>{
 if(book.format!=='EPUB'||!epubRenditionReady)return;
 const action=highlightMode?'auto':'none';
 const views=(renditionRef.current?.manager?.views?.all?.()||[]) as any[];
 views.forEach(view=>{
  const contentDocument=view.iframe?.contentDocument as Document|null|undefined;
  if(!contentDocument)return;
  contentDocument.documentElement.style.touchAction=action;
  if(contentDocument.body)contentDocument.body.style.touchAction=action;
 });
 },[book.format,epubRenditionReady,highlightMode]);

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
  queuedHighlightColorRef.current=null;
  queuedHighlightNoteRef.current=false;
  setPreselectedHighlightColor(null);
  setWaitingForHighlightNote(false);
  highlightModeRef.current=false;
  setHighlightMode(false);
  selectedTextRef.current?.removeAllRanges();
  selectedTextRef.current=null;
 }

 function toggleHighlightMode(){
  if(highlightModeRef.current){
   clearPendingSelection();
   return;
  }
  queuedHighlightColorRef.current=null;
  queuedHighlightNoteRef.current=false;
  setPreselectedHighlightColor(null);
  setWaitingForHighlightNote(false);
  highlightModeRef.current=true;
  setHighlightMode(true);
  setControls(true);
  setShowSettings(false);
 }

 function getEpubTurnPages(rendition:any,direction:EpubTurnDirection){
  const location=epubLocationRef.current;
  const manager=rendition?.manager;
  const views=(manager?.views?.all?.()||[]) as any[];
  if(!location||!manager)return null;
  const currentView=views.find(view=>view.section?.index===location.sectionIndex);
  if(!currentView)return null;
  let sectionIndex=location.sectionIndex;
  let page=location.page;
  if(direction==='next'){
   if(page<location.total)page++;
   else{
    const section=currentView.section.next();
    if(!section)return null;
    sectionIndex=section.index;
    page=1;
   }
  }else if(page>1){
   page--;
  }else{
   const section=currentView.section.prev();
   if(!section)return null;
   sectionIndex=section.index;
   const previousView=views.find(view=>view.section?.index===sectionIndex);
   const textWidth=previousView?.contents?.textWidth?.()||0;
   const delta=manager.layout?.delta||1;
   page=Math.max(1,Math.ceil(textWidth/delta));
  }
  return {
   from:findEpubPage(rendition,location.sectionIndex,location.page),
   to:findEpubPage(rendition,sectionIndex,page)
  };
 }

 async function prepareEpubTurn(rendition:any,direction:EpubTurnDirection){
  const stage=epubRef.current;
  const mount=epubTurnLayerRef.current;
  const pagesToTurn=getEpubTurnPages(rendition,direction);
  if(!stage||!mount||!pagesToTurn?.from)return null;
  return createEpubTurnSurface(stage,mount,pagesToTurn.from,pagesToTurn.to,direction);
 }

 async function completeEpubTurn(
  direction:EpubTurnDirection,
  rendition:any,
  surface:EpubTurnSurface|null,
  startProgress:number,
   commit:boolean,
   startTilt=0
 ){
  try{
  if(commit&&renditionRef.current===rendition){
   void Promise.resolve(rendition[direction]()).catch(()=>{
    setError('This EPUB page could not be turned. Please try again.');
   });
  }
   if(surface)await animateEpubTurn(surface,startProgress,commit?1:0,startTilt);
  }catch{
   setError('This EPUB page could not be turned. Please try again.');
  }finally{
   surface?.destroy();
   if(epubTurnSurfaceRef.current===surface)epubTurnSurfaceRef.current=null;
   epubTurningRef.current=false;
   setEpubTurning(false);
  }
 }

 async function turnEpub(direction:EpubTurnDirection,hideControls=false){
  const rendition=renditionRef.current;
  if(hideControls){
   setControls(false);
   setShowSettings(false);
  }
  if(!rendition||epubTurningRef.current)return;
  if(direction==='prev'&&epubBoundsRef.current.atStart)return;
  if(direction==='next'&&epubBoundsRef.current.atEnd)return;
  clearPendingSelection();
  setShowSettings(false);
  setControls(!hideControls);
  epubTurningRef.current=true;
  setEpubTurning(true);
  let surface:EpubTurnSurface|null=null;
  try{
   surface=await prepareEpubTurn(rendition,direction);
   if(renditionRef.current!==rendition){surface?.destroy();return}
   epubTurnSurfaceRef.current=surface;
   if(!surface)setSaveError('The page-turn animation is unavailable here; navigation will continue without it.');
  }catch{
   setSaveError('The page-turn animation could not be prepared; navigation will continue without it.');
  }
  await completeEpubTurn(direction,rendition,surface,0,true);
 }

 function getEpubPageContentDocument(){
  const views=(renditionRef.current?.manager?.views?.all?.()||[]) as any[];
  const sectionIndex=epubLocationRef.current?.sectionIndex;
  const currentView=views.find(view=>view.section?.index===sectionIndex&&view.iframe?.contentDocument);
  const view=currentView||views.find(item=>item.iframe?.contentDocument);
  return view?.iframe?.contentDocument as Document|null|undefined;
 }

 function handleEpubPointerDown(
  event:PointerEvent,
  contentDocument:Document,
  captureTarget:HTMLElement=contentDocument.documentElement,
  allowHighlightMode=false,
  allowExistingSelection=false,
  edgeSwipe=false
 ){
  if((highlightModeRef.current&&!allowHighlightMode)||(event.pointerType==='mouse'&&event.button!==0)||epubTurningRef.current||(!allowExistingSelection&&contentDocument.getSelection()?.toString().trim()))return false;
  const target=event.target as Element|null;
  if(target?.closest('a,button,input,textarea,select,[contenteditable="true"]'))return false;
  epubPointerRef.current={
   pointerId:event.pointerId,
   pointerType:event.pointerType,
   contentDocument,
   captureTarget,
   allowExistingSelection,
   highlightModeStart:allowHighlightMode&&highlightModeRef.current,
   edgeSwipe,
   startX:event.clientX,
   startY:event.clientY,
   currentX:event.clientX,
   currentY:event.clientY,
   startedAt:Date.now(),
   direction:null,
   active:false,
   released:false,
   cancelled:false,
   finishing:false,
   preparationFailed:false,
   progress:0,
   surface:null
  };
  return true;
 }

 function handleEpubPointerMove(event:PointerEvent){
  const gesture=epubPointerRef.current;
  if(!gesture||gesture.pointerId!==event.pointerId||gesture.finishing)return;
  const contentDocument=gesture.contentDocument;
  if(!gesture.allowExistingSelection&&contentDocument.getSelection()?.toString().trim()){
   if(gesture.active){
    finishEpubPointerAt(event.clientX,event.clientY,true);
    setEpubTextSelection(contentDocument,true);
   }else{
    epubPointerRef.current=null;
   }
   return;
  }
  gesture.currentX=event.clientX;
  gesture.currentY=event.clientY;
  const dx=event.clientX-gesture.startX;
  const dy=event.clientY-gesture.startY;
  if(!gesture.active){
   const threshold=gesture.edgeSwipe ? 6 : gesture.highlightModeStart ? 55 : 6;
   const verticalRatio=gesture.edgeSwipe ? .8 : gesture.highlightModeStart ? 1.3 : .8;
   if(Math.abs(dx)<threshold||Math.abs(dx)<Math.abs(dy)*verticalRatio)return;
   const direction=dx<0?'next':'prev';
   if((direction==='prev'&&epubBoundsRef.current.atStart)||(direction==='next'&&epubBoundsRef.current.atEnd)){
    epubPointerRef.current=null;
    return;
   }
   gesture.direction=direction;
   gesture.active=true;
   try{
    gesture.captureTarget.setPointerCapture(event.pointerId);
   }catch{
    setSaveError('Pointer capture is unavailable; keep the pointer within the reader while turning the page.');
   }
   epubTurningRef.current=true;
   setEpubTurning(true);
   clearPendingSelection();
   if(event.cancelable)event.preventDefault();
   const rendition=renditionRef.current;
   void prepareEpubTurn(rendition,direction).then(surface=>{
    if(epubPointerRef.current!==gesture){surface?.destroy();return}
    gesture.surface=surface;
     if(!surface){
      gesture.preparationFailed=true;
      setSaveError('The page-turn animation is unavailable here; navigation will continue without it.');
     }
    epubTurnSurfaceRef.current=surface;
    gesture.progress=getEpubDragProgress(gesture,surface);
    surface?.setProgress(gesture.progress,getEpubDragTilt(gesture,surface));
    if(gesture.released)finishEpubPointer(gesture);
   }).catch(()=>{
    gesture.preparationFailed=true;
    setSaveError('The page-turn animation could not be prepared; navigation will continue without it.');
    if(gesture.released)finishEpubPointer(gesture);
   });
  }
  if(!gesture.active)return;
  if(event.cancelable)event.preventDefault();
  if(contentDocument.getSelection()?.toString().trim())contentDocument.getSelection()?.removeAllRanges();
  gesture.progress=getEpubDragProgress(gesture,gesture.surface);
  gesture.surface?.setProgress(gesture.progress,getEpubDragTilt(gesture,gesture.surface));
 }

 function getEpubDragProgress(gesture:EpubPointerGesture,surface:EpubTurnSurface|null){
  const width=surface?.overlay.clientWidth||epubRef.current?.querySelector<HTMLElement>('.epub-container')?.clientWidth||1;
  return Math.max(0,Math.min(1,Math.abs(gesture.currentX-gesture.startX)/(0.9*width)));
 }

 function getEpubDragTilt(gesture:EpubPointerGesture,surface:EpubTurnSurface|null){
  const height=surface?.overlay.clientHeight||epubRef.current?.querySelector<HTMLElement>('.epub-container')?.clientHeight||1;
  const limit=height*.2;
  return Math.max(-limit,Math.min(limit,(gesture.currentY-gesture.startY)*.6));
 }

 function handleEpubPointerUp(event:PointerEvent){
  const gesture=epubPointerRef.current;
  if(!gesture||gesture.pointerId!==event.pointerId)return;
  if(!gesture.active){epubPointerRef.current=null;return}
  if(event.cancelable)event.preventDefault();
  finishEpubPointerAt(event.clientX,event.clientY);
 }

 function handleEpubPointerCancel(event:PointerEvent){
  const gesture=epubPointerRef.current;
  if(!gesture||gesture.pointerId!==event.pointerId)return;
  if(!gesture.active){epubPointerRef.current=null;return}
  finishEpubPointerAt(gesture.currentX,gesture.currentY,true);
 }

 function finishEpubPointerAt(x:number,y:number,cancelled=false){
  const gesture=epubPointerRef.current;
  if(!gesture||!gesture.active||gesture.finishing)return;
  gesture.currentX=x;
  gesture.currentY=y;
  gesture.progress=getEpubDragProgress(gesture,gesture.surface);
  gesture.cancelled=cancelled;
  gesture.released=true;
  finishEpubPointer(gesture);
 }

 function finishEpubPointer(gesture:EpubPointerGesture){
  if(gesture.finishing||!gesture.released||(!gesture.surface&&!gesture.preparationFailed))return;
  gesture.finishing=true;
  epubPointerRef.current=null;
  const elapsed=Math.max(1,Date.now()-gesture.startedAt);
  const velocity=Math.abs(gesture.currentX-gesture.startX)/elapsed;
  const commit=!gesture.cancelled&&(gesture.progress>0.35||velocity>0.5);
  const rendition=renditionRef.current;
  if(!rendition||!gesture.direction){
   gesture.surface?.destroy();
   epubTurnSurfaceRef.current=null;
   epubTurningRef.current=false;
   setEpubTurning(false);
   return;
  }
  void completeEpubTurn(gesture.direction,rendition,gesture.surface,gesture.progress,commit,getEpubDragTilt(gesture,gesture.surface));
 }

 function handleEpubEdgePointerDown(event:PointerEvent,captureTarget:HTMLElement){
  if(event.pointerType!=='touch')return;
  const contentDocument=getEpubPageContentDocument();
  if(!contentDocument||!handleEpubPointerDown(event,contentDocument,captureTarget,true,true,true))return;
  try{
   captureTarget.setPointerCapture(event.pointerId);
  }catch{
   setSaveError('Swipe tracking could not capture this gesture. Please keep your finger near the reader edge.');
  }
 }

 function handleEpubTapPointerDown(event:ReactPointerEvent<HTMLDivElement>){
  if((event.pointerType==='mouse'&&event.button!==0)||epubTurningRef.current)return;
  epubTapStartRef.current={pointerId:event.pointerId,x:event.clientX,y:event.clientY,startedAt:Date.now()};
  try{
   event.currentTarget.setPointerCapture(event.pointerId);
  }catch{
   epubTapStartRef.current=null;
  }
 }

 function handleEpubTapPointerUp(event:ReactPointerEvent<HTMLDivElement>){
  const start=epubTapStartRef.current;
  epubTapStartRef.current=null;
  if(!start||start.pointerId!==event.pointerId||epubTurningRef.current)return;
  if(Date.now()-start.startedAt>600||Math.hypot(event.clientX-start.x,event.clientY-start.y)>12)return;
  toggleReaderControls();
  setShowSettings(false);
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

 function captureCurrentEpubSelection(){
  if(book.format!=='EPUB')return null;
  const views=(renditionRef.current?.manager?.views?.all?.()||[]) as any[];
  for(const view of views){
   const contentDocument=view.iframe?.contentDocument as Document|null|undefined;
   const selection=contentDocument?.getSelection();
   if(!contentDocument||!selection||selection.isCollapsed||!selection.toString().trim())continue;
   const contents=epubContentsRef.current.get(contentDocument);
   if(!contents)continue;
   try{
    const epubCfi=contents.cfiFromRange(selection.getRangeAt(0));
    if(!epubCfi)continue;
    const pending:PendingSelection={
     label:selection.toString().trim(),
     position:progressRef.current.position||pageRef.current||1,
     epubCfi
    };
    selectedTextRef.current=selection;
    pendingSelectionRef.current=pending;
    setPendingSelection(pending);
    setControls(true);
    setShowSettings(false);
    return pending;
   }catch{
    setSaveError('The selected EPUB passage could not be located. Please select it again.');
    return null;
   }
  }
  return null;
 }

 function captureSelectionBeforeToolbarAction(){
  if(!pendingSelectionRef.current)captureCurrentEpubSelection();
 }

 function handleHighlightColorPick(color:HighlightColor){
  setSelectedColor(color);
  const selection=pendingSelectionRef.current||captureCurrentEpubSelection();
  if(selection){
   queuedHighlightColorRef.current=null;
   queuedHighlightNoteRef.current=false;
   setPreselectedHighlightColor(null);
   setWaitingForHighlightNote(false);
   void saveHighlight(color,false,selection);
   return;
  }
  queuedHighlightColorRef.current=color;
  setPreselectedHighlightColor(color);
 }

 function handleHighlightNoteClick(){
  if(pendingSelectionRef.current||captureCurrentEpubSelection()){
   queuedHighlightNoteRef.current=false;
   setWaitingForHighlightNote(false);
   setNoteKind('highlight');
   setNoteText('');
   setShowNote(true);
   return;
  }
  const shouldWait=!queuedHighlightNoteRef.current;
  queuedHighlightNoteRef.current=shouldWait;
  setWaitingForHighlightNote(shouldWait);
  if(shouldWait){
   setNoteKind('highlight');
   setNoteText('');
  }
 }

 async function saveHighlight(color:HighlightColor,withComment:boolean,selection=pendingSelection){
  if(!selection)return;
  if(book.format==='EPUB'&&!selection.epubCfi){
   setSaveError('The selected EPUB passage could not be located. Please select it again.');
   return;
  }
  const note:Note={
   id:crypto.randomUUID(),
   bookId:book.id,
   kind:'highlight',
   label:selection.label,
   text:withComment?noteText.trim():'',
   position:selection.position,
   color,
   scope:'page',
   startOffset:selection.startOffset,
   endOffset:selection.endOffset,
   epubCfi:selection.epubCfi||null,
   createdAt:Date.now()
  };
  try{
   await db.putNote(note);
   setNotes(current=>[...current,note]);
   if(pendingSelectionRef.current===selection){
    pendingSelectionRef.current=null;
    setPendingSelection(null);
    highlightModeRef.current=false;
    setHighlightMode(false);
   }
   queuedHighlightColorRef.current=null;
   queuedHighlightNoteRef.current=false;
   setPreselectedHighlightColor(null);
   setWaitingForHighlightNote(false);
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

 function cancelNoteDialog(){
  setShowNote(false);
  if(noteKind==='highlight')clearPendingSelection();
 }

 const readerBarsVisible=controls||!!pendingSelection||highlightMode;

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
   <div className="reader-top-section reader-top-leading">
    <button className="reader-back" aria-label="Back to library" onClick={()=>void closeReader()}><ChevronLeft/><span>Library</span></button>
   </div>
   <div className="reader-top-section reader-title-section">
    <div className="reader-title"><strong>{book.title}</strong><small>{book.format==='EPUB'?`Page ${page} of ${pages||'—'}`:book.author||book.format}</small></div>
   </div>
   <div className="reader-top-section reader-actions">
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
  {(pendingSelection||highlightMode)&&<div className="selection-toolbar" role="toolbar" aria-label="Highlight tools">
   <div className="highlight-swatches">{highlightPalette.map(color=><button type="button" key={color.id} aria-label={`Highlight ${color.label}`} aria-pressed={preselectedHighlightColor===color.id} title={color.label} style={{'--highlight-color':color.color} as CSSProperties&{'--highlight-color':string}} onPointerDown={captureSelectionBeforeToolbarAction} onTouchStart={captureSelectionBeforeToolbarAction} onClick={()=>handleHighlightColorPick(color.id)}/>)}</div>
   <button type="button" className="selection-comment" aria-pressed={waitingForHighlightNote} onPointerDown={captureSelectionBeforeToolbarAction} onTouchStart={captureSelectionBeforeToolbarAction} onClick={handleHighlightNoteClick}><MessageSquare size={14}/> Add note</button>
   {pendingSelection&&<button type="button" className="selection-dismiss" aria-label="Cancel highlight" title="Cancel highlight" onClick={clearPendingSelection}><X size={15}/></button>}
  </div>}
  {saveError&&<div className="reader-save-warning" role="status">{saveError}</div>}
  {error?<div className="reader-error">{error}</div>:book.format==='PDF'?<div className={`pdf-stage ${readerLayout==='scroll'?'scroll-mode':'page-mode'}`} ref={pdfStageRef} onMouseUp={capturePdfSelection} onTouchEnd={capturePdfSelectionAfterTouch} onClick={handleReaderTap}>
   {bookFile?<Document file={bookFile} onLoadSuccess={({numPages})=>{setPdfRestoreReady(false);setPdfReady(true);setPages(numPages);setPdfPagesWithoutText(new Set());setPdfPageRatios({});setPdfPageDimensions({});setPage(current=>Math.min(Math.max(1,current),numPages));setVisiblePdfPages(new Set([Math.min(Math.max(1,book.position||1),numPages)]))}} onLoadError={()=>setError('Unable to read this PDF. It may be corrupted or password protected.')} loading={<div className="reader-loading">Opening your book…</div>}>
    <div className="pdf-zoom-layer" ref={pdfZoomLayerRef}>
     {readerLayout==='scroll'&&pages>0?Array.from({length:pages},(_,i)=>renderPdfPage(i+1,visiblePdfPages.has(i+1))):renderPdfPage(Math.min(Math.max(1,page),pages||1))}
    </div>
   </Document>:<div className="reader-loading">Opening your book…</div>}
   {pdfPagesWithoutText.has(page)&&<div className="pdf-text-unavailable" role="status">No selectable text on this page. Offline OCR for image-only pages is not currently supported.</div>}
  </div>:<div className={`epub-stage epub-horizontal ${highlightMode?'epub-highlight-mode':''}`} id="epub-view" ref={epubRef}>
   {!bookFile&&<div className="reader-loading">Opening your book…</div>}
   <div className="epub-swipe-zone epub-swipe-zone-left" aria-hidden="true" onPointerDown={event=>handleEpubEdgePointerDown(event.nativeEvent,event.currentTarget)}/>
   <div className="epub-swipe-zone epub-swipe-zone-right" aria-hidden="true" onPointerDown={event=>handleEpubEdgePointerDown(event.nativeEvent,event.currentTarget)}/>
   <div className="epub-turn-layer" ref={epubTurnLayerRef}/>
   {!highlightMode&&!pendingSelection&&<div className="epub-tap-barrier" aria-hidden="true" onPointerDown={handleEpubTapPointerDown} onPointerUp={handleEpubTapPointerUp} onPointerCancel={event=>{if(epubTapStartRef.current?.pointerId===event.pointerId)epubTapStartRef.current=null}}/>}
  </div>}
  {readerBarsVisible&&<footer className="reader-bottom" onClick={event=>event.stopPropagation()} onTouchStart={event=>event.stopPropagation()} onTouchMove={event=>event.stopPropagation()} onTouchEnd={event=>event.stopPropagation()}>
   {book.format==='PDF'?<>
    {readerLayout==='pages'&&<button className="icon-button reader-bottom-section" aria-label="Previous page" disabled={page<=1} onClick={()=>turnPdfPage('prev')}><ChevronLeft/></button>}
    <span className="reader-bottom-section reader-bottom-status">Page <input aria-label="Page number" type="number" min="1" max={pages||undefined} value={pageInput} onChange={e=>setPageInput(e.target.value)} onBlur={()=>goToPage(pageInput)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();goToPage(pageInput);e.currentTarget.blur()}}}/> of {pages||'—'}</span>
    {readerLayout==='pages'&&<button className="icon-button reader-bottom-section" aria-label="Next page" disabled={!!pages&&page>=pages} onClick={()=>turnPdfPage('next')}><ChevronRight/></button>}
   </>:<>
     <button className="icon-button reader-bottom-section" aria-label="Previous page" disabled={epubTurning||epubBounds.atStart} onClick={()=>turnEpub('prev')}><ChevronLeft/></button>
     <span className="reader-bottom-section reader-bottom-status">{Math.round(epubProgress)}% read</span>
     <button className="icon-button reader-bottom-section" aria-label="Next page" disabled={epubTurning||epubBounds.atEnd} onClick={()=>turnEpub('next')}><ChevronRight/></button>
   </>}
   <button type="button" className={`icon-button reader-bottom-section reader-highlight-toggle ${highlightMode?'active':''}`} aria-label={highlightMode?'Cancel highlight mode':'Highlight text'} aria-pressed={highlightMode} title={highlightMode?'Cancel highlight mode':'Highlight text'} onClick={toggleHighlightMode}><PenLine/></button>
  </footer>}
  {showNote&&<div className="modal-backdrop" onClick={cancelNoteDialog}><div className="note-modal" onClick={e=>e.stopPropagation()}>
   <div className="modal-title"><strong>{noteKind==='bookmark'?'Save bookmark':noteKind==='highlight'?'Comment on highlight':'Add a page note'}</strong><button className="icon-button" aria-label="Close note dialog" onClick={cancelNoteDialog}>×</button></div>
   <p className="muted">{book.title} · Page/location {pendingSelection?.position||page}</p>
   {noteKind==='highlight'&&pendingSelection&&<blockquote className="selected-quote">{pendingSelection.label}</blockquote>}
   <textarea placeholder={noteKind==='bookmark'?'Add a thought (optional for bookmarks)…':noteKind==='highlight'?'Add a note about this passage…':'Write a note about this page…'} value={noteText} onChange={e=>setNoteText(e.target.value)}/>
   <button className="primary" onClick={()=>void addNote()}><Check size={16}/> Save {noteKind==='bookmark'?'bookmark':noteKind==='highlight'?'highlight and note':'note'}</button>
  </div></div>}
 </div>;
}
