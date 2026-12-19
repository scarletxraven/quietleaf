import {create} from 'zustand';
import type {Book} from './db';
export type AppTheme='light'|'dark'|'warm-dark'|'system';
export type ReaderTheme='light'|'dark'|'warm-dark'|'sepia'|'night';
export type AppTab='library'|'activity'|'saved'|'settings';
export const readerThemeForAppTheme=(theme:AppTheme,prefersDark=false):ReaderTheme=>theme==='system'?(prefersDark?'dark':'light'):theme;
type State={books:Book[];tab:AppTab;appTheme:AppTheme;readerTheme:ReaderTheme;readerThemeLinked:boolean;activeBook:Book|null;refresh:()=>Promise<void>;setTab:(tab:State['tab'])=>void;setActive:(book:Book|null)=>void;setAppTheme:(v:State['appTheme'])=>void;setReaderTheme:(v:State['readerTheme'])=>void;setReaderThemeLinked:(v:boolean)=>void};
export const useStore=create<State>((set)=>({books:[],tab:'library',appTheme:'light',readerTheme:'light',readerThemeLinked:true,activeBook:null,refresh:async()=>{const {db}=await import('./db');set({books:(await db.books()).sort((a,b)=>b.addedAt-a.addedAt)})},setTab:tab=>set({tab}),setActive:activeBook=>set({activeBook}),setAppTheme:appTheme=>set({appTheme}),setReaderTheme:readerTheme=>set({readerTheme}),setReaderThemeLinked:readerThemeLinked=>set({readerThemeLinked})}));
