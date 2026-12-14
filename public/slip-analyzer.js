const form=document.querySelector('#slip-form');
const input=document.querySelector('#slip-image');
const preview=document.querySelector('#slip-preview');
const submit=document.querySelector('#slip-submit');
const status=document.querySelector('#slip-status');
const result=document.querySelector('#slip-result');
let selectedFile=null,previewUrl=null;
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const list=values=>Array.isArray(values)&&values.length?'<ul>'+values.map(value=>'<li>'+escapeHtml(value)+'</li>').join('')+'</ul>':'<p>Brak potwierdzonych danych.</p>';
input?.addEventListener('change',()=>{
 selectedFile=input.files?.[0]||null;result.replaceChildren();
 if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=null;preview.hidden=!selectedFile;
 if(!selectedFile)return;
 if(!['image/jpeg','image/png','image/webp'].includes(selectedFile.type)||selectedFile.size>3*1024*1024){
  selectedFile=null;input.value='';preview.hidden=true;status.textContent='Wybierz JPG, PNG lub WEBP do 3 MB.';return;
 }
 previewUrl=URL.createObjectURL(selectedFile);preview.innerHTML='<img alt="Podgląd kuponu"><span></span>';
 preview.querySelector('img').src=previewUrl;preview.querySelector('span').textContent=selectedFile.name;status.textContent='Zdjęcie gotowe do analizy.';
});
form?.addEventListener('submit',async event=>{
 event.preventDefault();if(!selectedFile){status.textContent='Najpierw wybierz zdjęcie kuponu.';return;}
 submit.disabled=true;submit.textContent='Analizuję…';result.replaceChildren();
 status.textContent='Odczytuję typy, dopasowuję wydarzenia do źródeł i sprawdzam historię. To może chwilę potrwać.';
 try{
  const dataUrl=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('Nie udało się odczytać zdjęcia.'));reader.readAsDataURL(selectedFile);});
  const response=await fetch('/api/analyze-slip',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({image:dataUrl,mimeType:selectedFile.type})});
  const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.error||body.message||'Analiza nie powiodła się.');
  renderAnalysis(body.analysis||{});status.textContent='Analiza zakończona. Zweryfikuj, czy odczyt kuponu zgadza się ze zdjęciem.';
 }catch(error){status.textContent=error.message||'Wystąpił błąd.';}
 finally{submit.disabled=false;submit.textContent='Przeanalizuj kupon';}
});
function renderAnalysis(data){
 if(!data.readable){result.innerHTML='<div class="slip-card"><h3>Nie udało się odczytać kuponu</h3><p></p></div>';result.querySelector('p').textContent=data.summary||'Prześlij wyraźniejsze zdjęcie.';return;}
 const score=Number(data.overallScore),scoreHtml=data.overallScore!==null&&Number.isFinite(score)?'<div class="slip-score"><strong>'+escapeHtml(score.toFixed(1).replace('.',','))+'<small>/10</small></strong><span>Ocena dostępnych argumentów, nie szansa wygranej</span></div>':'<div class="slip-warning"><b>Nie wystawiono oceny całego kuponu</b><p>Brak wystarczających danych. Nie zastępujemy ich ogólnikami.</p></div>';
 const selections=Array.isArray(data.selections)?data.selections:[];
 const banner=data.verificationMode==='structured_sports_data'?'<div class="slip-info"><b>Źródła: dane historyczne SportLab / ESPN</b><p>Każdy typ jest dopasowywany do konkretnego wydarzenia. Brak danych oznacza brak oceny, a nie automatyczną ocenę neutralną.</p></div>':'<div class="slip-warning"><b>Weryfikacja danych niedostępna</b></div>';
 const cards=selections.map((item,index)=>{
  const facts=Array.isArray(item.evidence)&&item.evidence.length?'<h4>Fakty i statystyki źródłowe</h4>'+list(item.evidence):'';
  const date=item.fixtureDate?'<p class="small">Termin: '+escapeHtml(new Date(item.fixtureDate).toLocaleString('pl-PL'))+'</p>':'';
  const source=item.sourceUrl?'<p class="small">Źródło: <a href="'+escapeHtml(item.sourceUrl)+'" target="_blank" rel="noopener noreferrer">'+escapeHtml(item.source||'Dane źródłowe')+'</a></p>':'';
  return '<section><div class="slip-selection-head"><b>'+(index+1)+'. '+escapeHtml(item.event||'Nieodczytane wydarzenie')+'</b><strong>'+(item.score==null?'Brak oceny':escapeHtml(item.score+'/10'))+'</strong></div>'+
   '<p><b>'+escapeHtml(item.market||'Rynek nieodczytany')+'</b> · '+escapeHtml(item.pick||'Typ nieodczytany')+(item.line!=null?' · linia '+escapeHtml(item.line):'')+(item.odds?' · kurs '+escapeHtml(item.odds):'')+'</p>'+
   '<p>'+escapeHtml(item.reason||'Brak uzasadnienia.')+'</p>'+date+
   '<div class="slip-highlights"><div><b>Argumenty na plus</b>'+list(item.positives)+'</div><div><b>Argumenty na minus</b>'+list(item.negatives)+'</div></div>'+
   facts+'<p><small>Ryzyko: '+escapeHtml(item.risk||'nieocenione')+' · status danych: '+escapeHtml(item.dataStatus||'brak')+'</small></p>'+source+
   (item.dataWarning?'<p class="slip-warning">'+escapeHtml(item.dataWarning)+'</p>':'')+'</section>';
 }).join('');
 result.innerHTML='<article class="slip-card">'+banner+scoreHtml+'<h3>Ocena całego kuponu</h3><p>'+escapeHtml(data.summary||'')+'</p>'+
  '<div class="slip-highlights"><div><b>Co przemawia na plus</b>'+list(data.couponPositives)+'</div><div><b>Co przemawia na minus</b>'+list(data.couponNegatives)+'</div></div>'+
  '<div class="slip-highlights"><div><b>Najmocniejszy punkt</b><p>'+escapeHtml(data.strongestPoint||'Brak danych')+'</p></div><div><b>Największe ryzyko</b><p>'+escapeHtml(data.riskiestPoint||'Brak danych')+'</p></div></div>'+
  '<h3>Analiza każdego typu osobno</h3><div class="slip-selections">'+cards+'</div>'+
  (data.missingInformation?.length?'<h3>Brakujące informacje</h3>'+list(data.missingInformation):'')+
  '<p class="small">'+escapeHtml(data.limitations||'Brak potwierdzenia aktualnych informacji.')+'</p>'+
  '<p class="small">Oceny opisują jakość dostępnych argumentów. Nie są prawdopodobieństwem wygranej ani rekomendacją stawki.</p></article>';
}
