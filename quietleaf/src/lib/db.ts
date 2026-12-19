import {openDB,type IDBPDatabase,type IDBPObjectStore,type IDBPTransaction} from 'idb';

export type BookRecord={
 id:string;
 title:string;
 author:string;
 format:'PDF'|'EPUB';
 size:number;
 addedAt:number;
 lastOpened:number|null;
 cover?:string;
 favorite?:boolean;
 archived?:boolean;
};

export type ReadingProgress={
 bookId:string;
 progress:number;
 position:number;
 scrollOffset:number;
 totalPages:number|null;
 completed:boolean;
 readingSeconds:number;
 pagesRead:number;
 epubCfi:string|null;
 updatedAt:number;
};

export type Book=BookRecord&ReadingProgress&{favorite:boolean;archived:boolean};
export type BookFile={bookId:string;file:Blob};
export type Session={id:string;bookId:string;startedAt:number;endedAt:number|null;seconds:number};
export type Note={
 id:string;
 bookId:string;
 kind:'bookmark'|'note'|'highlight';
 label:string;
 text:string;
 position:number;
 createdAt:number;
 color?:string;
 scope?:'book'|'page';
 startOffset?:number;
 endOffset?:number;
 epubCfi?:string|null;
};
export type Collection={id:string;name:string;bookIds:string[];createdAt:number;updatedAt:number};
type LegacyBook=BookRecord&{file:Blob;progress:number;position:number;totalPages:number|null;completed:boolean;readingSeconds:number;epubCfi?:string|null};

type UpgradeTransaction=IDBPTransaction<unknown,string[],'versionchange'>;
type UpgradeStore=IDBPObjectStore<unknown,string[],string,'versionchange'>;

function ensureStore(db:IDBPDatabase<unknown>,transaction:UpgradeTransaction,name:string,keyPath?:string):UpgradeStore{
 if(db.objectStoreNames.contains(name))return transaction.objectStore(name);
 return db.createObjectStore(name,keyPath?{keyPath}:{});
}

function ensureBookIndex(store:UpgradeStore){
 if(!store.indexNames.contains('bookId'))store.createIndex('bookId','bookId');
}

function upgradeDatabase(db:IDBPDatabase<unknown>,oldVersion:number,_newVersion:number|null,transaction:UpgradeTransaction){
 const books=ensureStore(db,transaction,'books','id');
 const bookFiles=ensureStore(db,transaction,'bookFiles','bookId');
 const progress=ensureStore(db,transaction,'readingProgress','bookId');
 const readingSessions=ensureStore(db,transaction,'readingSessions','id');
 const bookmarks=ensureStore(db,transaction,'bookmarks','id');
 const highlights=ensureStore(db,transaction,'highlights','id');
 const notes=ensureStore(db,transaction,'notes','id');
 ensureStore(db,transaction,'collections','id');
 ensureStore(db,transaction,'settings');
 for(const store of [readingSessions,bookmarks,highlights,notes])ensureBookIndex(store);

 if(oldVersion!==1)return;

 void (async()=>{
  let bookCursor=await books.openCursor();
  while(bookCursor){
   const legacy=bookCursor.value as LegacyBook;
   const {file,progress:percentage,position,totalPages,completed,readingSeconds,epubCfi,...record}=legacy;
   await Promise.all([
    bookFiles.put({bookId:record.id,file}),
    progress.put({
     bookId:record.id,
     progress:percentage??0,
     position:position??0,
     scrollOffset:0,
     totalPages:totalPages??null,
     completed:completed??false,
     readingSeconds:readingSeconds??0,
     pagesRead:0,
     epubCfi:epubCfi??null,
     updatedAt:Date.now()
    } satisfies ReadingProgress),
    bookCursor.update(record)
   ]);
   bookCursor=await bookCursor.continue();
  }

  let noteCursor=await notes.openCursor();
  while(noteCursor){
   const note=noteCursor.value as Note;
   if(note.kind==='bookmark'){
    await bookmarks.put(note);
    await noteCursor.delete();
   }else if(note.kind==='highlight'){
    await highlights.put(note);
    await noteCursor.delete();
   }
   noteCursor=await noteCursor.continue();
  }

  if(db.objectStoreNames.contains('sessions')){
   const legacySessions=await transaction.objectStore('sessions').getAll() as Session[];
   await Promise.all(legacySessions.map(session=>readingSessions.put(session)));
   db.deleteObjectStore('sessions');
  }
 })().catch(()=>{
  transaction.abort();
 });
}

export const databaseStatus={upgradeBlocked:false};
const dbPromise=openDB('quietleaf-local',2,{
 upgrade:upgradeDatabase,
 blocked(){
  databaseStatus.upgradeBlocked=true;
  if(typeof window!=='undefined')window.dispatchEvent(new Event('quietleaf-storage-status'));
 },
});
void dbPromise.then(()=>{
 if(databaseStatus.upgradeBlocked){
  databaseStatus.upgradeBlocked=false;
  if(typeof window!=='undefined')window.dispatchEvent(new Event('quietleaf-storage-status'));
 }
},()=>{});

function mergeBook(record:BookRecord,progress?:ReadingProgress):Book{
 return {
  ...record,
  favorite:record.favorite??false,
  archived:record.archived??false,
  bookId:record.id,
  progress:progress?.progress??0,
  position:progress?.position??0,
  scrollOffset:progress?.scrollOffset??0,
  totalPages:progress?.totalPages??null,
  completed:progress?.completed??false,
  readingSeconds:progress?.readingSeconds??0,
  pagesRead:progress?.pagesRead??0,
  epubCfi:progress?.epubCfi??null,
  updatedAt:progress?.updatedAt??0
 };
}

export const db={
 async books():Promise<Book[]>{
  const database=await dbPromise;
  const transaction=database.transaction(['books','readingProgress'],'readonly');
  const [records,progress]=await Promise.all([
   transaction.objectStore('books').getAll() as Promise<BookRecord[]>,
   transaction.objectStore('readingProgress').getAll() as Promise<ReadingProgress[]>
  ]);
  await transaction.done;
  const progressByBook=new Map(progress.map(item=>[item.bookId,item]));
  return records.map(record=>mergeBook(record,progressByBook.get(record.id)));
 },
 async book(id:string):Promise<Book|undefined>{
  const database=await dbPromise;
  const transaction=database.transaction(['books','readingProgress'],'readonly');
  const [record,progress]=await Promise.all([
   transaction.objectStore('books').get(id) as Promise<BookRecord|undefined>,
   transaction.objectStore('readingProgress').get(id) as Promise<ReadingProgress|undefined>
  ]);
  await transaction.done;
  return record?mergeBook(record,progress):undefined;
 },
 async bookFile(id:string):Promise<Blob|undefined>{
  const value=await (await dbPromise).get('bookFiles',id) as BookFile|undefined;
  return value?.file;
 },
 async addBook(book:BookRecord,file:Blob){
  const database=await dbPromise;
  const transaction=database.transaction(['books','bookFiles','readingProgress'],'readwrite');
  const progress:ReadingProgress={
   bookId:book.id,
   progress:0,
   position:0,
   scrollOffset:0,
   totalPages:null,
   completed:false,
   readingSeconds:0,
   pagesRead:0,
   epubCfi:null,
   updatedAt:Date.now()
  };
  await Promise.all([
   transaction.objectStore('books').add(book),
   transaction.objectStore('bookFiles').add({bookId:book.id,file} satisfies BookFile),
   transaction.objectStore('readingProgress').add(progress)
  ]);
  await transaction.done;
 },
 async putBookRecord(record:BookRecord){
  const transaction=(await dbPromise).transaction('books','readwrite');
  await transaction.store.put(record);
  await transaction.done;
 },
 async updateBookMetadata(id:string,patch:Partial<Pick<BookRecord,'favorite'|'archived'>>){
  const transaction=(await dbPromise).transaction('books','readwrite');
  const record=await transaction.store.get(id) as BookRecord|undefined;
  if(!record){
   await transaction.done;
   throw new Error(`Book ${id} could not be found.`);
  }
  await transaction.store.put({...record,...patch});
  await transaction.done;
 },
 async setBookCompleted(id:string,completed:boolean){
  const transaction=(await dbPromise).transaction('readingProgress','readwrite');
  const progress=await transaction.store.get(id) as ReadingProgress|undefined;
  if(!progress){
   await transaction.done;
   throw new Error(`Reading progress for book ${id} could not be found.`);
  }
  await transaction.store.put({...progress,completed,updatedAt:Date.now()});
  await transaction.done;
 },
 async collections():Promise<Collection[]>{
  return (await dbPromise).getAll('collections') as Promise<Collection[]>;
 },
 async putCollection(collection:Collection){
  const transaction=(await dbPromise).transaction('collections','readwrite');
  await transaction.store.put(collection);
  await transaction.done;
 },
 async deleteCollection(id:string){
  const transaction=(await dbPromise).transaction('collections','readwrite');
  await transaction.store.delete(id);
  await transaction.done;
 },
  async touchBook(id:string,lastOpened:number){
   const database=await dbPromise;
   const transaction=database.transaction('books','readwrite');
   const record=await transaction.store.get(id);
   if(record){record.lastOpened=lastOpened;await transaction.store.put(record)}
   await transaction.done;
  },
 async putProgress(progress:ReadingProgress){
  const transaction=(await dbPromise).transaction('readingProgress','readwrite');
  await transaction.store.put(progress);
  await transaction.done;
 },
 async saveCheckpoint(progress:ReadingProgress,session:Session,previousSession?:Session){
  const transaction=(await dbPromise).transaction(['readingProgress','readingSessions'],'readwrite');
  await Promise.all([
   transaction.objectStore('readingProgress').put(progress),
   transaction.objectStore('readingSessions').put(session),
   ...(previousSession?[transaction.objectStore('readingSessions').put(previousSession)]:[])
  ]);
  await transaction.done;
 },
 async deleteBook(id:string){
  const database=await dbPromise;
  const transaction=database.transaction(['books','bookFiles','readingProgress','readingSessions','bookmarks','highlights','notes','collections'],'readwrite');
  await Promise.all([
   transaction.objectStore('books').delete(id),
   transaction.objectStore('bookFiles').delete(id),
   transaction.objectStore('readingProgress').delete(id)
  ]);
  for(const name of ['readingSessions','bookmarks','highlights','notes']){
   const store=transaction.objectStore(name);
   const keys=await store.index('bookId').getAllKeys(id);
   await Promise.all(keys.map(key=>store.delete(key)));
  }
  const collectionStore=transaction.objectStore('collections');
  const collections=await collectionStore.getAll() as Collection[];
  await Promise.all(collections.filter(collection=>collection.bookIds.includes(id)).map(collection=>collectionStore.put({
   ...collection,
   bookIds:collection.bookIds.filter(bookId=>bookId!==id),
   updatedAt:Date.now()
  })));
  await transaction.done;
 },
 async sessions(){return (await dbPromise).getAll('readingSessions') as Promise<Session[]>},
 async putSession(session:Session){
  const transaction=(await dbPromise).transaction('readingSessions','readwrite');
  await transaction.store.put(session);
  await transaction.done;
 },
 async notes():Promise<Note[]>{
  const database=await dbPromise;
  const transaction=database.transaction(['notes','bookmarks','highlights'],'readonly');
  const [notes,bookmarks,highlights]=await Promise.all([
   transaction.objectStore('notes').getAll() as Promise<Note[]>,
   transaction.objectStore('bookmarks').getAll() as Promise<Note[]>,
   transaction.objectStore('highlights').getAll() as Promise<Note[]>
  ]);
  await transaction.done;
  return [...notes,...bookmarks,...highlights];
 },
 async putNote(note:Note){
  const store=note.kind==='bookmark'?'bookmarks':note.kind==='highlight'?'highlights':'notes';
  const transaction=(await dbPromise).transaction(store,'readwrite');
  await transaction.store.put(note);
  await transaction.done;
 },
 async deleteNote(id:string){
  const database=await dbPromise;
  const transaction=database.transaction(['notes','bookmarks','highlights'],'readwrite');
  await Promise.all(['notes','bookmarks','highlights'].map(name=>transaction.objectStore(name).delete(id)));
  await transaction.done;
 },
 async setting<T>(key:string,fallback:T):Promise<T>{
  const value=await (await dbPromise).get('settings',key);
  return (value===undefined?fallback:value) as T;
 },
 async setSetting(key:string,value:unknown){
  const transaction=(await dbPromise).transaction('settings','readwrite');
  await transaction.store.put(value,key);
  await transaction.done;
 },
 async requestPersistentStorage():Promise<boolean|null>{
  if(!navigator.storage?.persist)return null;
  return navigator.storage.persist();
 },
 async storageEstimate():Promise<StorageEstimate|null>{
  if(!navigator.storage?.estimate)return null;
  return navigator.storage.estimate();
 }
};
