import {useCallback,useEffect,useMemo,useState,type FormEvent,type RefObject} from 'react';
import {Archive,BookOpen,Check,FileText,Grid2X2,Info,List,Plus,Search,Star,Trash2,X} from 'lucide-react';
import type {Book,Collection,Note} from '../lib/db';
import {highlightColor} from '../lib/annotations';
import {db} from '../lib/db';
import './library.css';

type Props={
 books:Book[];
 visibleBooks:Book[];
 query:string;
 setQuery:(value:string)=>void;
 layout:'grid'|'list';
 setLayout:(value:'grid'|'list')=>void;
 sort:string;
 setSort:(value:string)=>void;
 importing:boolean;
 fileRef:RefObject<HTMLInputElement>;
 onImportFiles:(files:FileList|null)=>Promise<void>;
 onOpenBook:(book:Book)=>void;
 onRemoveBook:(book:Book)=>Promise<void>;
 refreshBooks:()=>Promise<void>;
 notes:Note[];
 onAddJournalNote:(bookId:string,text:string)=>Promise<void>;
};

const suggestedCollections=['Novels','Manga','Philosophy'];

export default function LibraryCatalog({
 books,visibleBooks,query,setQuery,layout,setLayout,sort,setSort,importing,fileRef,onImportFiles,onOpenBook,onRemoveBook,refreshBooks,notes,onAddJournalNote
}:Props){
 const [collections,setCollections]=useState<Collection[]>([]);
 const [selectedFilter,setSelectedFilter]=useState('all');
 const [creatingCollection,setCreatingCollection]=useState(false);
 const [collectionName,setCollectionName]=useState('');
 const [collectionError,setCollectionError]=useState('');
 const [operationError,setOperationError]=useState('');
 const [detailsBookId,setDetailsBookId]=useState<string|null>(null);

 const reloadCollections=useCallback(async()=>{
  try{
   const next=await db.collections();
   setCollections(next.sort((a,b)=>a.name.localeCompare(b.name)));
   setCollectionError('');
  }catch{
   setCollectionError('Collections could not be loaded from this device.');
  }
 },[]);

 useEffect(()=>{void reloadCollections()},[reloadCollections]);

 const detailsBook=books.find(book=>book.id===detailsBookId)||null;
 const visible=useMemo(()=>visibleBooks.filter(book=>{
  if(selectedFilter==='all')return !book.archived;
  if(selectedFilter==='reading')return !book.archived&&!book.completed&&book.progress>0;
  if(selectedFilter==='want')return !book.archived&&!book.completed&&book.progress===0;
  if(selectedFilter==='completed')return !book.archived&&book.completed;
  if(selectedFilter==='favorites')return !book.archived&&book.favorite;
  if(selectedFilter==='archived')return book.archived;
  const collection=collections.find(item=>`collection:${item.id}`===selectedFilter);
  return collection?!book.archived&&collection.bookIds.includes(book.id):!book.archived;
 }),[visibleBooks,selectedFilter,collections]);

 const continueReading=books.filter(book=>!book.archived&&!book.completed&&book.progress>0).slice(0,3);

 async function createCollection(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const name=collectionName.trim();
  if(!name){setCollectionError('Enter a name for your collection.');return}
  if(collections.some(collection=>collection.name.toLocaleLowerCase()===name.toLocaleLowerCase())){
   setCollectionError('A collection with that name already exists.');
   return;
  }
  const collection:Collection={id:crypto.randomUUID(),name,bookIds:[],createdAt:Date.now(),updatedAt:Date.now()};
  try{
   await db.putCollection(collection);
   await reloadCollections();
   setSelectedFilter(`collection:${collection.id}`);
   setCollectionName('');
   setCreatingCollection(false);
  }catch{
   setCollectionError('The collection could not be saved to this device.');
  }
 }

 async function toggleFavorite(book:Book){
  try{
   await db.updateBookMetadata(book.id,{favorite:!book.favorite});
   await refreshBooks();
   setOperationError('');
  }catch{
   setOperationError('The favorite setting could not be saved.');
  }
 }

 async function removeBook(book:Book){
  await onRemoveBook(book);
  await reloadCollections();
 }

 async function toggleCollectionBook(collection:Collection,book:Book){
  const hasBook=collection.bookIds.includes(book.id);
  const updated:Collection={
   ...collection,
   bookIds:hasBook?collection.bookIds.filter(id=>id!==book.id):[...collection.bookIds,book.id],
   updatedAt:Date.now()
  };
  try{
   await db.putCollection(updated);
   await reloadCollections();
   setOperationError('');
  }catch{
   setOperationError('Collection membership could not be saved.');
  }
 }

 async function updateMetadata(book:Book,patch:{favorite?:boolean;archived?:boolean}){
  try{
   await db.updateBookMetadata(book.id,patch);
   await refreshBooks();
   setOperationError('');
  }catch{
   setOperationError('Book information could not be saved.');
  }
 }

 async function updateCompleted(book:Book,completed:boolean){
  try{
   await db.setBookCompleted(book.id,completed);
   await refreshBooks();
   setOperationError('');
  }catch{
   setOperationError('Completion status could not be saved.');
  }
 }

 async function deleteFromDetails(book:Book){
  await removeBook(book);
  setDetailsBookId(null);
 }

 const countFor=(filter:string)=>books.filter(book=>{
  if(filter==='all')return !book.archived;
  if(filter==='reading')return !book.archived&&!book.completed&&book.progress>0;
  if(filter==='want')return !book.archived&&!book.completed&&book.progress===0;
  if(filter==='completed')return !book.archived&&book.completed;
  if(filter==='favorites')return !book.archived&&book.favorite;
  if(filter==='archived')return book.archived;
  const collection=collections.find(item=>`collection:${item.id}`===filter);
  return collection?!book.archived&&collection.bookIds.includes(book.id):false;
 }).length;

 const currentCollection=selectedFilter.startsWith('collection:')
  ?collections.find(item=>`collection:${item.id}`===selectedFilter)
  :undefined;
 const sectionTitle=currentCollection?.name||({
  all:'All books',
  reading:'Currently reading',
  want:'Want to read',
  completed:'Completed',
  favorites:'Favorites',
  archived:'Archived'
 }[selectedFilter]||'All books');

 return <section className="page library-catalog">
  <input ref={fileRef} type="file" accept=".pdf,.epub,application/pdf,application/epub+zip" multiple hidden onChange={event=>void onImportFiles(event.currentTarget.files)}/>
  {books.length===0?<div className="empty-state"><div className="empty-art"><div className="empty-book"><BookOpen size={45}/></div><span className="spark spark-one">✳</span><span className="spark spark-two">✦</span><span className="leaf-shape">⌁</span></div><p className="eyebrow">A FRESH PAGE</p><h2>Your library is waiting.</h2><p>Bring your own books and make this space yours.<br/>Your collection stays private on this device.</p><button className="primary" onClick={()=>fileRef.current?.click()}><Plus size={17}/> Import your first book</button><div className="supported">Supports PDF and EPUB files</div></div>:<>
   {continueReading.length>0&&selectedFilter==='all'&&<div className="continue-block"><div className="section-top"><h2>Continue reading</h2></div><div className="continue-row">{continueReading.map(book=><button className="continue-card" key={book.id} onClick={()=>onOpenBook(book)}><div className="mini-cover">{book.cover?<img src={book.cover} alt={`Cover of ${book.title}`}/>:book.format==='PDF'?<FileText/>:<BookOpen/>}</div><div className="continue-info"><strong>{book.title}</strong><span>{book.author||book.format}</span><div className="progress"><i style={{width:`${book.progress}%`}}/></div><small>{Math.round(book.progress)}% read</small></div></button>)}</div></div>}

   <div className="library-filter-row">
    <div className="library-filter-list" aria-label="Library views">
     {[
      ['all','All books'],
      ['reading','Currently reading'],
      ['want','Want to read'],
      ['completed','Completed'],
      ['favorites','Favorites'],
      ['archived','Archived']
     ].map(([id,label])=><button type="button" className={`library-filter ${selectedFilter===id?'selected':''}`} key={id} onClick={()=>setSelectedFilter(id)}>{label}<span>{countFor(id)}</span></button>)}
     {collections.map(collection=><button type="button" className={`library-filter ${selectedFilter===`collection:${collection.id}`?'selected':''}`} key={collection.id} onClick={()=>setSelectedFilter(`collection:${collection.id}`)}>{collection.name}<span>{collection.bookIds.length}</span></button>)}
    </div>
    <button type="button" className="new-collection-button" onClick={()=>{setCreatingCollection(value=>!value);setCollectionError('')}}><Plus size={15}/> New collection</button>
   </div>

   {creatingCollection&&<form className="collection-create" onSubmit={createCollection}>
    <label htmlFor="collection-name">Create a collection</label>
    <input id="collection-name" autoFocus maxLength={40} value={collectionName} onChange={event=>setCollectionName(event.target.value)} placeholder="e.g. Novels, Manga, Philosophy"/>
    <div className="collection-suggestions">{suggestedCollections.map(name=><button type="button" key={name} onClick={()=>setCollectionName(name)}>{name}</button>)}</div>
    <div className="collection-create-actions"><button type="button" className="secondary-button" onClick={()=>{setCreatingCollection(false);setCollectionError('')}}>Cancel</button><button type="submit" className="primary"><Plus size={15}/>Create</button></div>
    {collectionError&&<span className="library-error" role="alert">{collectionError}</span>}
   </form>}

   {(operationError||collectionError)&&!creatingCollection&&<div className="library-error" role="alert">{operationError||collectionError}</div>}

   <div className="library-toolbar">
    <div className="library-toolbar-title">
     <h2>{sectionTitle} <span className="count">{visible.length}</span></h2>
     <button className="primary" onClick={()=>fileRef.current?.click()} disabled={importing}><Plus size={16}/>{importing?'Importing…':'Import books'}</button>
    </div>
    <div className="toolbar-controls">
     <div className="searchbox"><Search size={16}/><input aria-label="Search book titles" placeholder="Search by title or author" value={query} onChange={event=>setQuery(event.target.value)}/></div>
     <select value={sort} onChange={event=>setSort(event.target.value)} aria-label="Sort books"><option value="recent">Recently opened</option><option value="title">Title</option><option value="added">Date added</option></select>
     <div className="view-toggle"><button className={layout==='grid'?'chosen':''} onClick={()=>setLayout('grid')} aria-label="Grid view"><Grid2X2 size={17}/></button><button className={layout==='list'?'chosen':''} onClick={()=>setLayout('list')} aria-label="List view"><List size={18}/></button></div>
    </div>
   </div>

   {visible.length===0?<div className="empty-search"><Search/><strong>{query?'No books found':'Nothing in this view yet'}</strong><span>{query?'Try a different title or author.':'Add books here or choose another library view.'}</span></div>:<div className={layout==='grid'?'book-grid':'book-list'}>{visible.map(book=><BookCard key={book.id} book={book} layout={layout} open={()=>onOpenBook(book)} details={()=>setDetailsBookId(book.id)} favorite={()=>void toggleFavorite(book)} remove={()=>void removeBook(book)}/>)}</div>}
  </>}

  {detailsBook&&<BookDetails
   book={detailsBook}
   collections={collections}
   notes={notes}
   onAddJournalNote={onAddJournalNote}
   onClose={()=>setDetailsBookId(null)}
   onOpen={()=>{setDetailsBookId(null);onOpenBook(detailsBook)}}
   onToggleFavorite={()=>void updateMetadata(detailsBook,{favorite:!detailsBook.favorite})}
   onToggleCompleted={()=>void updateCompleted(detailsBook,!detailsBook.completed)}
   onToggleArchived={()=>void updateMetadata(detailsBook,{archived:!detailsBook.archived})}
   onToggleCollection={collection=>void toggleCollectionBook(collection,detailsBook)}
   onDelete={()=>void deleteFromDetails(detailsBook)}
   error={operationError}
  />}
 </section>;
}

function BookCard({book,layout,open,details,favorite,remove}:{book:Book;layout:'grid'|'list';open:()=>void;details:()=>void;favorite:()=>void;remove:()=>void}){
 return <article className={`book-card ${layout}`}>
  <button className="cover" onClick={open} aria-label={`Read ${book.title}`}>
   <div className={`cover-art ${book.format.toLowerCase()}`}>{book.cover?<img className="book-cover" src={book.cover} alt={`Cover of ${book.title}`}/>:<>{book.format==='PDF'?<FileText size={29}/>:<BookOpen size={29}/>}<small>{book.format}</small></>}{book.favorite&&<span className="cover-favorite"><Star size={15} fill="currentColor"/></span>}</div>
  </button>
  <button className="book-info" onClick={open}>
   <strong>{book.title}</strong><span>{book.author||'Unknown author'}</span><div className="progress"><i style={{width:`${book.progress}%`}}/></div><small>{book.completed?'Completed':book.progress?`${Math.round(book.progress)}% read`:'Not started'} · {book.format}</small>
  </button>
  <div className="book-card-actions">
   <button className={`icon-button ${book.favorite?'is-favorite':''}`} onClick={favorite} title={book.favorite?'Remove favorite':'Add favorite'} aria-label={book.favorite?'Remove favorite':'Add favorite'}><Star size={16} fill={book.favorite?'currentColor':'none'}/></button>
   <button className="icon-button" onClick={details} title="Book information" aria-label={`Book information for ${book.title}`}><Info size={16}/></button>
   <button className="icon-button delete-book" onClick={remove} title="Delete book" aria-label={`Delete ${book.title}`}><Trash2 size={16}/></button>
  </div>
 </article>;
}

function BookDetails({book,collections,notes,onAddJournalNote,onClose,onOpen,onToggleFavorite,onToggleCompleted,onToggleArchived,onToggleCollection,onDelete,error}:{
 book:Book;
 collections:Collection[];
 notes:Note[];
 onAddJournalNote:(bookId:string,text:string)=>Promise<void>;
 onClose:()=>void;
 onOpen:()=>void;
 onToggleFavorite:()=>void;
 onToggleCompleted:()=>void;
 onToggleArchived:()=>void;
 onToggleCollection:(collection:Collection)=>void;
 onDelete:()=>void;
 error:string;
}){
 const [journalSort,setJournalSort]=useState<'chronological'|'page'>('chronological');
 const [journalDraft,setJournalDraft]=useState('');
 const [showJournalForm,setShowJournalForm]=useState(false);
 const [journalError,setJournalError]=useState('');
 const [savingJournal,setSavingJournal]=useState(false);
 const formatSize=(size:number)=>{
  if(size<1024)return `${size} B`;
  const units=['KB','MB','GB'];
  let value=size/1024,index=0;
  while(value>=1024&&index<units.length-1){value/=1024;index++}
  return `${value.toFixed(1)} ${units[index]}`;
 };
 const date=(value:number|null)=>value?new Date(value).toLocaleString():'Never';
 const journalEntries=notes
  .filter(note=>note.bookId===book.id)
  .sort((a,b)=>journalSort==='page'
   ?a.position-b.position||a.createdAt-b.createdAt
   :a.createdAt-b.createdAt);
 async function saveJournalNote(){
  const text=journalDraft.trim();
  if(!text)return;
  setSavingJournal(true);
  setJournalError('');
  try{
   await onAddJournalNote(book.id,text);
   setJournalDraft('');
   setShowJournalForm(false);
  }catch{
   setJournalError('Your journal note could not be saved.');
  }finally{
   setSavingJournal(false);
  }
 }

 return <div className="book-details-backdrop" onClick={onClose}>
  <section className="book-details-panel" role="dialog" aria-modal="true" aria-labelledby="book-details-title" onClick={event=>event.stopPropagation()}>
   <div className="book-details-header"><span>BOOK INFORMATION</span><button className="icon-button" onClick={onClose} aria-label="Close book information"><X size={18}/></button></div>
   <div className="book-details-intro">
    <div className={`book-details-cover ${book.format.toLowerCase()}`}>{book.cover?<img src={book.cover} alt={`Cover of ${book.title}`}/>:book.format==='PDF'?<FileText size={30}/>:<BookOpen size={30}/>}</div>
    <div><p className="eyebrow">{book.format}</p><h2 id="book-details-title">{book.title}</h2><p>{book.author||'Unknown author'}</p><button className="primary" onClick={onOpen}><BookOpen size={16}/> Read book</button></div>
   </div>
   <dl className="book-metadata">
    <div><dt>File size</dt><dd>{formatSize(book.size)}</dd></div>
    <div><dt>Added</dt><dd>{date(book.addedAt)}</dd></div>
    <div><dt>Last opened</dt><dd>{date(book.lastOpened)}</dd></div>
    <div><dt>Reading progress</dt><dd>{Math.round(book.progress)}%{book.totalPages?` · Page ${book.position} of ${book.totalPages}`:''}</dd></div>
    <div><dt>Reading time</dt><dd>{Math.floor(book.readingSeconds/60)} min</dd></div>
    <div><dt>Status</dt><dd>{book.archived?'Archived':book.completed?'Completed':book.progress>0?'Currently reading':'Want to read'}</dd></div>
   </dl>
   <section className="book-journal">
    <div className="book-journal-heading"><div><h3>My Reading Journal</h3><small>{journalEntries.length} saved item{journalEntries.length===1?'':'s'}</small></div><button type="button" className="journal-add-button" onClick={()=>setShowJournalForm(value=>!value)}><Plus size={15}/>{showJournalForm?'Cancel':'Add note'}</button></div>
    <div className="journal-sort"><span>Organize by</span><button type="button" className={journalSort==='chronological'?'selected':''} onClick={()=>setJournalSort('chronological')}>Date</button><button type="button" className={journalSort==='page'?'selected':''} onClick={()=>setJournalSort('page')}>Page</button></div>
    {showJournalForm&&<form className="journal-form" onSubmit={event=>{event.preventDefault();void saveJournalNote()}}><textarea aria-label="Standalone journal note" placeholder="Write a thought about this book…" value={journalDraft} onChange={event=>setJournalDraft(event.target.value)}/><button type="submit" className="primary" disabled={savingJournal||!journalDraft.trim()}>{savingJournal?'Saving…':'Save note'}</button></form>}
    {journalError&&<p className="library-error" role="alert">{journalError}</p>}
    {journalEntries.length===0?<p className="journal-empty">Thoughts, highlights, and bookmarks for this book will appear here.</p>:<div className="journal-list">{journalEntries.map(note=><article className="journal-entry" key={note.id}><small>{note.scope==='book'||note.position===0?'Book note':`Page ${note.position}`} · {date(note.createdAt)}</small>{note.kind==='highlight'&&<blockquote style={{backgroundColor:`color-mix(in srgb,${highlightColor(note.color)} 26%,transparent)`}}>{note.label}</blockquote>}{note.kind==='bookmark'&&<strong>{note.label}</strong>}{note.kind==='note'&&note.label!=='Reading journal'&&<strong>{note.label}</strong>}{note.text&&<p>{note.text}</p>}</article>)}</div>}
   </section>
   <section className="book-detail-collections"><h3>Collections</h3>{collections.length?collections.map(collection=><label key={collection.id}><input type="checkbox" checked={collection.bookIds.includes(book.id)} onChange={()=>onToggleCollection(collection)}/><span>{collection.name}</span></label>):<p>Create a collection in your library to organize this book.</p>}</section>
   <div className="book-detail-actions">
    <button type="button" className={book.favorite?'selected':''} onClick={onToggleFavorite}><Star size={16} fill={book.favorite?'currentColor':'none'}/>{book.favorite?'Favorited':'Add favorite'}</button>
    <button type="button" className={book.completed?'selected':''} onClick={onToggleCompleted}><Check size={16}/>{book.completed?'Mark as unread':'Mark completed'}</button>
    <button type="button" disabled={!book.completed&&!book.archived} onClick={onToggleArchived}><Archive size={16}/>{book.archived?'Restore to library':'Archive book'}</button>
   </div>
   {!book.completed&&!book.archived&&<p className="archive-hint">Mark this book completed before archiving it.</p>}
   {error&&<p className="library-error" role="alert">{error}</p>}
   <div className="book-details-footer"><button type="button" className="danger-button" onClick={onDelete}><Trash2 size={16}/> Delete book</button></div>
  </section>
 </div>;
}
