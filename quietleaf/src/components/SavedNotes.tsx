import {useMemo,useState} from 'react';
import {Bookmark,BookMarked,Download,FileText,Search,StickyNote,Trash2} from 'lucide-react';
import type {Book,Note} from '../lib/db';
import {highlightColor} from '../lib/annotations';
import './saved-notes.css';

type Props={
 books:Book[];
 notes:Note[];
 onDeleteNote:(note:Note)=>Promise<void>;
};

const filters=['all','highlight','note','bookmark'] as const;
type Filter=typeof filters[number];

function escapeHtml(value:string){
 return value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]||char));
}

function noteLocation(note:Note){
 return note.scope==='book'||note.position===0?'Book note':`Page ${note.position}`;
}

function exportText(notes:Note[],books:Book[]){
 return ['Quietleaf · Reading notes and highlights','',...notes.flatMap(note=>{
  const book=books.find(item=>item.id===note.bookId);
  return [
   `${book?.title||'Book unavailable'} · ${note.kind} · ${noteLocation(note)} · ${new Date(note.createdAt).toLocaleString()}`,
   note.kind==='highlight'?`“${note.label}”`:note.label,
   note.text,
   ''
  ].filter(Boolean);
 })].join('\n');
}

export default function SavedNotes({books,notes,onDeleteNote}:Props){
 const [query,setQuery]=useState('');
 const [filter,setFilter]=useState<Filter>('all');
 const [error,setError]=useState('');
 const bookById=useMemo(()=>new Map(books.map(book=>[book.id,book])),[books]);
 const visibleNotes=useMemo(()=>notes
  .filter(note=>filter==='all'||note.kind===filter)
  .filter(note=>{
   const book=bookById.get(note.bookId);
   const searchText=[book?.title,note.kind,note.label,note.text,noteLocation(note)].join(' ').toLocaleLowerCase();
   return searchText.includes(query.trim().toLocaleLowerCase());
  })
  .sort((a,b)=>b.createdAt-a.createdAt),[bookById,filter,notes,query]);

 async function deleteNote(note:Note){
  try{
   await onDeleteNote(note);
   setError('');
  }catch{
   setError('This saved item could not be deleted. Try again.');
  }
 }

 function downloadTxt(){
  const blob=new Blob([exportText(visibleNotes,books)],{type:'text/plain;charset=utf-8'});
  const url=URL.createObjectURL(blob);
  const link=document.createElement('a');
  link.href=url;
  link.download='quietleaf-reading-journal.txt';
  link.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  setError('');
 }

 function printPdf(){
  const printWindow=window.open('','_blank');
  if(!printWindow){
   setError('Allow pop-ups to export your notes as a PDF.');
   return;
  }
  const entries=visibleNotes.map(note=>{
   const title=bookById.get(note.bookId)?.title||'Book unavailable';
   const quote=note.kind==='highlight'?`<blockquote style="background:${highlightColor(note.color)}35;border-color:${highlightColor(note.color)}">${escapeHtml(note.label)}</blockquote>`:'';
   const label=note.kind==='highlight'?'Highlighted passage':note.label;
   return `<article><small>${escapeHtml(title)} · ${escapeHtml(noteLocation(note))} · ${escapeHtml(new Date(note.createdAt).toLocaleString())}</small><h2>${escapeHtml(label)}</h2>${quote}<p>${escapeHtml(note.text)}</p></article>`;
  }).join('');
  printWindow.document.open();
  printWindow.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Quietleaf reading journal</title><style>
   body{font:14px/1.6 system-ui,sans-serif;color:#252a26;max-width:760px;margin:40px auto;padding:0 24px}
   h1{font:32px Georgia,serif;margin:0 0 8px}header{margin-bottom:28px}
   header p,small{color:#69716a;font-size:11px}
   article{break-inside:avoid;border-top:1px solid #dfe3dd;padding:16px 0}
   article h2{font:19px Georgia,serif;margin:6px 0}
   blockquote{margin:8px 0;padding:8px 12px;border-left:3px solid #9db59e;background:#f2f5f0}
   article p{white-space:pre-wrap;margin:8px 0}
   @page{margin:18mm}
  </style></head><body><header><h1>Reading journal</h1><p>Quietleaf · ${visibleNotes.length} saved item${visibleNotes.length===1?'':'s'}</p></header>${entries||'<p>No saved notes or highlights.</p>'}</body></html>`);
  printWindow.document.close();
  printWindow.addEventListener('afterprint',()=>printWindow.close(),{once:true});
  window.setTimeout(()=>{
   try{
    printWindow.focus();
    printWindow.print();
    setError('');
   }catch{
    setError('The PDF export could not be opened. Try printing this page instead.');
   }
  },250);
 }

 return <section className="page saved-notes-page">
  <div className="page-heading"><div><p className="eyebrow">YOUR PERSONAL REFERENCES</p><h1>Saved</h1><p className="subheading">Bookmarks, notes and passages you want to keep.</p></div></div>
  <div className="saved-notes-toolbar">
   <label className="searchbox"><Search size={16}/><input aria-label="Search notes and highlights" placeholder="Search notes and highlights" value={query} onChange={event=>setQuery(event.target.value)}/></label>
   <div className="saved-notes-exports">
    <button type="button" onClick={downloadTxt} disabled={!visibleNotes.length}><Download size={15}/>Export TXT</button>
    <button type="button" onClick={printPdf} disabled={!visibleNotes.length}><FileText size={15}/>Export PDF</button>
   </div>
  </div>
  <div className="saved-notes-filters" aria-label="Filter saved items">
   {filters.map(value=><button type="button" key={value} className={filter===value?'selected':''} onClick={()=>setFilter(value)}>{value==='all'?'All':value==='highlight'?'Highlights':value==='bookmark'?'Bookmarks':'Notes'}<span>{value==='all'?notes.length:notes.filter(note=>note.kind===value).length}</span></button>)}
  </div>
  {error&&<p className="saved-notes-error" role="alert">{error}</p>}
  {visibleNotes.length===0
   ?<div className="empty-state compact"><div className="empty-art small"><Bookmark size={38}/></div><h2>{query?'No matching saved items':'Nothing saved just yet.'}</h2><p>{query?'Try a different search.':'Bookmarks, notes, and highlights from your books will appear here.'}</p></div>
   :<div className="saved-list">{visibleNotes.map(note=>{
    const book=bookById.get(note.bookId);
    const title=note.kind==='highlight'?'Highlighted passage':note.kind==='bookmark'?note.label:note.scope==='book'?'Book note':note.label||'Page note';
    const icon=note.kind==='bookmark'?<Bookmark/>:note.kind==='highlight'?<BookMarked/>:<StickyNote/>;
      const highlightStyle=note.kind==='highlight'?{color:highlightColor(note.color),backgroundColor:`color-mix(in srgb,${highlightColor(note.color)} 26%,transparent)`}:undefined;
    return <article className="saved-item" key={note.id}>
       <div className="saved-icon" style={highlightStyle}>{icon}</div>
     <div className="saved-item-content">
      <strong>{title}</strong>
        {note.kind==='highlight'&&<blockquote style={{borderColor:highlightColor(note.color),backgroundColor:`color-mix(in srgb,${highlightColor(note.color)} 26%,transparent)`}}>{note.label}</blockquote>}
      {note.text&&<p>{note.text}</p>}
      <small>{book?.title||'Book unavailable'} · {noteLocation(note)} · {new Date(note.createdAt).toLocaleDateString()}</small>
     </div>
     <button className="icon-button" aria-label={`Delete saved item: ${title}`} onClick={()=>void deleteNote(note)}><Trash2 size={16}/></button>
    </article>;
   })}</div>}
 </section>;
}
