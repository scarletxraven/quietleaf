import {useEffect,useState} from 'react';
import {BookOpen,ChartNoAxesColumn,Check,Clock3} from 'lucide-react';
import type {Book,Session} from '../lib/db';
import {db} from '../lib/db';
import './activity-stats.css';

type Props={
 books:Book[];
 totalReadingSeconds:number;
 completed:number;
};

function formatDuration(seconds:number){
 const minutes=Math.floor(seconds/60);
 const hours=Math.floor(minutes/60);
 return hours?`${hours}h ${minutes%60}m`:`${minutes}m`;
}

export default function ActivityStats({books,totalReadingSeconds,completed}:Props){
 const [sessions,setSessions]=useState<Session[]|null>(null);
 const [error,setError]=useState('');

 useEffect(()=>{
  let cancelled=false;
  db.sessions().then(result=>{
   if(cancelled)return;
   setSessions(result);
  }).catch(()=>{
   if(!cancelled)setError('Average daily reading could not be calculated from local sessions.');
  });
  return()=>{cancelled=true};
 },[]);

 const activeDays=sessions
  ?new Set(sessions.filter(session=>session.seconds>0).map(session=>new Date(session.startedAt).toDateString())).size
  :0;
 const pagesRead=books.reduce((total,book)=>total+book.pagesRead,0);
 const average=sessions===null?'…':error?'—':activeDays?formatDuration(totalReadingSeconds/activeDays):'—';

 return <>
  <div className="stats-grid">
   <StatCard label="Reading time" value={formatDuration(totalReadingSeconds)} detail="Across all books" icon={<Clock3/>}/>
   <StatCard label="Pages read" value={pagesRead.toLocaleString()} detail="Tracked from current positions onward" icon={<BookOpen/>}/>
   <StatCard label="Books completed" value={completed.toLocaleString()} detail="In your local library" icon={<Check/>}/>
   <StatCard label="Average daily reading" value={average} detail="Across active reading days" icon={<ChartNoAxesColumn/>}/>
  </div>
  {error&&<p className="activity-stats-error" role="alert">{error}</p>}
 </>;
}

function StatCard({label,value,detail,icon}:{label:string;value:string;detail:string;icon:React.ReactNode}){
 return <div className="stat-card">
  <div className="stat-icon">{icon}</div>
  <span>{label}</span>
  <strong>{value}</strong>
  <small className="stat-detail">{detail}</small>
 </div>;
}
