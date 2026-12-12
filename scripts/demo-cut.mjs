// Offline rehearsal using browser captures from check-project.mjs. macOS say, ffmpeg and ffprobe required.
// Reads and writes in FRAMES_DIR (same default as check-project.mjs: dist/validation/frames/ in this repository);
// the video lands in its parent folder.
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const frames = process.env.FRAMES_DIR ?? fileURLToPath(new URL('../dist/validation/frames/',import.meta.url));
if (!process.env.CHROME_PATH) throw new Error('Set CHROME_PATH to a local Chrome or Chromium executable.');
process.chdir(frames);
const script = [
  ['06-home','Would you ship a better AI if it broke a decision your team already made? Takeover helps software teams catch that risk before changing how they route Jira tickets.'],
  ['07-card','Start with forty nine historical Kafka tickets. The AI sends this bug to Group Coordinator. The Jira reviewer chose Streams. Who should own it?'],
  ['08-reason','I choose Streams and explain why. Saving my choice turns this ticket into a test that future versions have to pass.'],
  ['09-score','Here are two previously recorded runs. Version B matches thirty nine human decisions, up from thirty seven. It fixes three tickets, including our bug. But it breaks one.'],
  ['10-test','Look at ticket twenty one two forty four. The earlier agent got this one right. I want to protect that decision, so I save the reason.'],
  ['11-blocked','The score is still thirty nine. But now Takeover blocks activation because version B fails a test I saved. The average hid that risk.'],
  ['12-history','I reject the change. The local history keeps the score and the failed test so I can explain my decision later.'],
  ['01-open','Now let’s see how a team can share a test. This is our working project page running locally, with simulated Jira and Forge storage.'],
  ['02-save','I open a payment incident. Takeover reconstructs the title before the component changed. Payments owns retry safety, so I save that decision with my reason.'],
  ['03-shared','A second browser page can now find the test. The backend checks Jira access before returning a ticket or its reason.'],
  ['04-block','Someone proposes Checkout. We can check that suggestion without changing Jira. It conflicts with our shared test. The same check powers our read only Rovo action.'],
  ['05-pass','Payments passes. That’s the idea behind Takeover. Turn one human correction into a check the whole team can use before the next change.'],
];
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH,headless:true});
const run=(bin,args)=>execFileSync(bin,args,{encoding:'utf8'});
const parts=[];
try {
  const page=await browser.newPage();
  await page.setViewport({width:1440,height:900});
  for (const [name,text] of script) {
    const src=(await readFile(name+'.png')).toString('base64');
    const label=Number(name.slice(0,2))<=5?'PROJECT WORKSPACE   /   SIMULATED JIRA + STORAGE':'KAFKA DEMO   /   RECORDED MODEL OUTPUTS';
    await page.setContent(`<style>body{margin:0;background:#222;color:#fffaf0;font:24px Arial}img{display:block}footer{height:90px;display:flex;align-items:center;justify-content:space-between;padding:0 40px}b{color:#ffe14d}span{font-size:19px;letter-spacing:1px}</style><img width="1440" height="810" src="data:image/png;base64,${src}"><footer><b>Takeover</b><span>${label}</span></footer>`);
    await page.screenshot({path:name+'-frame.png'});
    run('say',['-v','Daniel','-r','158','-o',name+'.aiff',text]);
    const duration=Number(run('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',name+'.aiff']))+0.65;
    run('ffmpeg',['-loglevel','error','-y','-loop','1','-framerate','12','-i',name+'-frame.png','-i',name+'.aiff','-af','apad','-ar','44100','-c:a','aac','-b:a','112k','-c:v','libx264','-preset','veryfast','-tune','stillimage','-crf','17','-pix_fmt','yuv420p','-t',duration.toFixed(2),name+'.mp4']);
    parts.push("file '"+name+".mp4'");
  }
  await writeFile('parts.txt',parts.join('\n'));
  run('ffmpeg',['-loglevel','error','-y','-f','concat','-safe','0','-i','parts.txt','-c','copy','-movflags','+faststart','../takeover-rehearsal.mp4']);
} finally { await browser.close(); }
