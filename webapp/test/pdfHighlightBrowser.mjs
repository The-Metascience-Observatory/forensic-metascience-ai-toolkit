// PdfPane text highlighter on a real PDF: selecting text while `highlighting`
// paints yellow rectangles on that page, they survive a re-render at another
// zoom (stored as page fractions, per PDF, in localStorage), and a clear removes them.
import {chromium} from 'playwright';
import ts from 'typescript';
import {readFileSync, existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {addReact} from './reactGlobals.mjs';

const pdfPath='../tests/fixtures/papers/high_value_pdfs_to_run_on/10.1371--journal.pone.0069841/10.1371--journal.pone.0069841.pdf';
if(!existsSync(pdfPath)||readFileSync(pdfPath).subarray(0,4).toString()!=='%PDF'){console.log('PDF highlight: fixture PDF not present (LFS); unmeasured');process.exit(0);}
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
try {
  const page=await browser.newPage({viewport:{width:1000,height:800}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://pdf-highlight.test/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/paper.pdf')return route.fulfill({contentType:'application/pdf',body:readFileSync(pdfPath)});
    if(path==='/pdf.mjs')return route.fulfill({contentType:'text/javascript',body:readFileSync('node_modules/pdfjs-dist/build/pdf.mjs')});
    if(path==='/pdf.worker.min.mjs')return route.fulfill({contentType:'text/javascript',body:readFileSync('public/pdf.worker.min.mjs')});
    return route.fulfill({contentType:'text/html',body:'<div id="root" style="height:760px"></div>'});
  });
  await page.goto('http://pdf-highlight.test/');
  await page.addStyleTag({content:readFileSync('app/globals.css','utf8')});
  await addReact(page);
  await page.evaluate(async()=>window.modules={react:window.React,'pdfjs-dist':await import('http://pdf-highlight.test/pdf.mjs')});
  for(const [name,file] of [
    ['./paneDocument.ts','lib/paneDocument.ts'],['../affine.ts','lib/affine.ts'],['./geometry/project.ts','lib/geometry/project.ts'],
    ['./flipArrow.ts','lib/flipArrow.ts'],['@/lib/flipArrow','lib/flipArrow.ts'],['./FlipArrow','app/images/FlipArrow.tsx'],['@/app/images/FlipArrow','app/images/FlipArrow.tsx'],
    ['./affine.ts','lib/affine.ts'],['@/lib/imagePdfBoxes','lib/imagePdfBoxes.ts'],['@/lib/textHighlightBoxes','lib/textHighlightBoxes.ts'],
    ['@/lib/severity','lib/severity.ts'],['@/lib/targets','lib/targets.ts'],
    ['./FindBar','app/components/FindBar.tsx'],['@/app/components/FindBar','app/components/FindBar.tsx'],
    ['@/lib/pdfjs','lib/pdfjs.ts'],
    ['./textLayer','app/components/pdf/textLayer.ts'],['./paintHits','app/components/pdf/paintHits.ts'],['./usePdfDocument','app/components/pdf/usePdfDocument.ts'],
    ['./highlights','app/components/pdf/highlights.ts'],
    ['pdf','app/components/pdf/PdfPane.tsx'],
  ]) {
    const code=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{jsx:ts.JsxEmit.React,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
    await page.addScriptTag({content:`(()=>{const exports={};const require=n=>window.modules[n];${code}\nwindow.modules[${JSON.stringify(name)}]=exports;})();`});
  }
  await page.evaluate(()=>{
    window.counts=[];
    window.root=ReactDOM.createRoot(document.getElementById('root'));
    window.show=(p={})=>window.root.render(React.createElement(window.modules.pdf.PdfPane,{
      url:'http://pdf-highlight.test/paper.pdf',locator:null,label:'',zoom:1,highlighting:true,
      onHighlightCount:n=>window.counts.push(n),...p}));
    window.show();
  });
  const span=page.locator('[data-page="1"] .textLayer span').filter({hasText:/\w{4,}/}).first();
  await span.waitFor({timeout:30000});
  const box=await span.boundingBox();
  await page.mouse.move(box.x+1,box.y+box.height/2);await page.mouse.down();
  await page.mouse.move(box.x+box.width-1,box.y+box.height/2,{steps:5});await page.mouse.up();
  const marks=page.locator('[data-page="1"] .pdf-user-highlight');
  await marks.first().waitFor();
  const mark=await marks.first().boundingBox();
  assert.ok(Math.abs(mark.y-box.y)<box.height && mark.width>box.width*0.5,'highlight sits on the selected text');
  assert.equal(await page.evaluate(()=>window.getSelection().isCollapsed),true,'selection is consumed');
  assert.equal(await page.evaluate(()=>window.counts.at(-1)),1);
  const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('pdf.highlights.http://pdf-highlight.test/paper.pdf')));
  assert.equal(stored.length,1);assert.equal(stored[0].page,1);
  // Re-render at another zoom with the tool off: the highlight comes back, scaled.
  await page.evaluate(()=>window.show({zoom:1.5,highlighting:false}));
  const scaledW=await page.waitForFunction((w)=>{const m=document.querySelector('[data-page="1"] .pdf-user-highlight');const r=m&&m.getBoundingClientRect().width;return r&&Math.abs(r/w-1)>0.2?r:null;},mark.width).then(h=>h.jsonValue());
  const scaled={width:scaledW};
  assert.ok(Math.abs(scaled.width/mark.width-1.5)<0.05,`highlight scales with zoom (${scaled.width/mark.width})`);
  await page.screenshot({path:'/tmp/pdf-highlight-test.png'});
  await page.evaluate(()=>window.show({zoom:1.5,highlighting:false,clearHighlightsNonce:1}));
  await page.waitForFunction(()=>!document.querySelector('.pdf-user-highlight'));
  assert.equal(await page.evaluate(()=>localStorage.getItem('pdf.highlights.http://pdf-highlight.test/paper.pdf')),null);
  assert.equal(await page.evaluate(()=>window.counts.at(-1)),0);
  assert.deepEqual(errors,[]);
  console.log('PDF highlight: select -> paint, persist, rescale on zoom, clear passed');
} finally {await browser.close();}
