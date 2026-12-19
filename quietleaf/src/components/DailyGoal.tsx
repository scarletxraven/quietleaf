import {useEffect,useRef,useState} from 'react';
import {Check} from 'lucide-react';
import {db} from '../lib/db';
import './daily-goal.css';

type Props={
 goal:number;
 onGoalChange:(goal:number)=>void;
};

export default function DailyGoal({goal,onGoalChange}:Props){
 const [todaySeconds,setTodaySeconds]=useState(0);
 const [error,setError]=useState('');
 const todayKey=useRef(new Date().toDateString());

 useEffect(()=>{
  let cancelled=false;
  let midnightTimer=0;
  async function loadTodayReading(){
   try{
    const today=new Date().toDateString();
    if(todayKey.current!==today){
     todayKey.current=today;
     setTodaySeconds(0);
    }
    const sessions=await db.sessions();
    if(cancelled)return;
    const seconds=sessions.reduce((total,session)=>
     new Date(session.startedAt).toDateString()===today?total+session.seconds:total,0);
    setTodaySeconds(seconds);
    setError('');
   }catch{
    if(!cancelled)setError("Today's reading time could not be loaded from this device.");
   }
  }
  function scheduleMidnightRefresh(){
   const nextMidnight=new Date();
   nextMidnight.setHours(24,0,0,0);
   midnightTimer=window.setTimeout(()=>{
    void loadTodayReading();
    scheduleMidnightRefresh();
   },nextMidnight.getTime()-Date.now()+25);
  }
  const handleVisibilityChange=()=>{
   if(document.visibilityState==='visible')void loadTodayReading();
  };
  void loadTodayReading();
  const interval=window.setInterval(()=>void loadTodayReading(),15000);
  scheduleMidnightRefresh();
  document.addEventListener('visibilitychange',handleVisibilityChange);
  return()=>{
   cancelled=true;
   window.clearInterval(interval);
   window.clearTimeout(midnightTimer);
   document.removeEventListener('visibilitychange',handleVisibilityChange);
  };
 },[]);

 const minutes=Math.floor(todaySeconds/60);
 const progressMinutes=Math.min(minutes,goal);
 const percentage=Math.min(100,Math.round(minutes/goal*100));
 const goalReached=todaySeconds>=goal*60;
 const remaining=Math.max(0,Math.ceil((goal*60-todaySeconds)/60));

 return <div className="panel goal-panel">
  <p className="eyebrow">DAILY INTENTION</p>
  <h2>Make time to read</h2>
  <div className="daily-goal-progress">
   <div className="daily-goal-summary">
    <strong>{progressMinutes} / {goal} min</strong>
    <span>{percentage}%</span>
   </div>
   <div className="daily-goal-track" role="progressbar" aria-label="Daily reading goal" aria-valuemin={0} aria-valuemax={goal} aria-valuenow={Math.min(minutes,goal)}>
    <span style={{width:`${percentage}%`}}/>
   </div>
   <p className={`daily-goal-message ${goalReached?'is-complete':''}`} aria-live="polite">
    {goalReached?<><Check size={15}/> Daily goal reached. {minutes>goal?`You've read ${minutes} minutes today.`:"You met today's reading intention."}</>:`${remaining} minutes remaining to reach your goal.`}
   </p>
  </div>
  {error&&<p className="daily-goal-error" role="alert">{error}</p>}
  <div className="goal-number">{goal}<small> minutes / day</small></div>
  <input type="range" min="5" max="120" step="5" value={goal} onChange={event=>onGoalChange(Number(event.target.value))}/>
  <p className="muted">Your goal and today's reading time are stored on this device.</p>
 </div>;
}
