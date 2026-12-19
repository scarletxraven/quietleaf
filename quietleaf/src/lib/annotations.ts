export const highlightPalette=[
 {id:'yellow',label:'Yellow',color:'#f5d76e'},
 {id:'green',label:'Green',color:'#98d7a5'},
 {id:'blue',label:'Blue',color:'#8fc9ef'},
 {id:'pink',label:'Pink',color:'#e8a9c5'}
] as const;

export type HighlightColor=typeof highlightPalette[number]['id'];

export function highlightColor(value:string|undefined){
 return highlightPalette.find(color=>color.id===value)?.color||highlightPalette[0].color;
}
