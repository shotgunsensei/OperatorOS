'use client';

import {useRef,useState} from 'react';
import styles from './pilot.module.css';

export default function ManualDemoEmail({inbox,subject,body}:{inbox:string;subject:string;body:string}){
  const template=`To: ${inbox}\nSubject: ${subject}\n\n${body}`;
  const [feedback,setFeedback]=useState('');
  const manual=useRef<HTMLDetailsElement>(null),field=useRef<HTMLTextAreaElement>(null);
  async function copyTemplate(){
    try{
      await navigator.clipboard.writeText(template);
      setFeedback('Copied. Paste it into your email and send it when ready.');
    }catch{
      if(manual.current)manual.current.open=true;
      field.current?.focus();
      field.current?.select();
      setFeedback('Copy the selected template, then paste it into your email.');
    }
  }
  return <div role="group" aria-label="Manual demo email" className={styles.manual}>
    <div>To: <strong>{inbox}</strong><br />Subject: <strong>{subject}</strong></div>
    <button type="button" className={styles.copy} onClick={()=>void copyTemplate()}>Copy email template</button>
    <p role="status" className={styles.copyFeedback}>{feedback}</p>
    <details ref={manual}>
      <summary>Show copyable template</summary>
      <label><span>Demo request email template</span><textarea ref={field} readOnly value={template} rows={7} /></label>
    </details>
  </div>;
}
