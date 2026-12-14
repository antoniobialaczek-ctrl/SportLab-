const form = document.querySelector('#slip-form');
const input = document.querySelector('#slip-image');
const preview = document.querySelector('#slip-preview');
const submit = document.querySelector('#slip-submit');
const status = document.querySelector('#slip-status');
const result = document.querySelector('#slip-result');
let selectedFile = null;
let previewUrl = null;

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const scoreLabel = score => score >= 8 ? 'Relatywnie niższe ryzyko' : score >= 6 ? 'Umiarkowane ryzyko' : score >= 4 ? 'Podwyższone ryzyko' : 'Wysokie ryzyko';

input?.addEventListener('change', () => {
  selectedFile = input.files?.[0] || null;
  result.replaceChildren();
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  preview.hidden = !selectedFile;
  if (!selectedFile) return;
  if (!['image/jpeg','image/png','image/webp'].includes(selectedFile.type) || selectedFile.size > 3 * 1024 * 1024) {
    selectedFile = null; input.value = ''; preview.hidden = true;
    status.textContent = 'Wybierz JPG, PNG lub WEBP o rozmiarze do 3 MB.'; return;
  }
  previewUrl = URL.createObjectURL(selectedFile);
  preview.innerHTML = '<img alt="Podgląd przesłanego kuponu"><span></span>';
  preview.querySelector('img').src = previewUrl;
  preview.querySelector('span').textContent = selectedFile.name;
  status.textContent = 'Zdjęcie gotowe do analizy.';
});

form?.addEventListener('submit', async event => {
  event.preventDefault();
  if (!selectedFile) { status.textContent = 'Najpierw wybierz zdjęcie kuponu.'; return; }
  submit.disabled = true; submit.textContent = 'Analizuję…'; result.replaceChildren();
  status.textContent = 'AI odczytuje kupon i ocenia poszczególne zdarzenia. To może chwilę potrwać.';
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Nie udało się odczytać zdjęcia.'));
      reader.readAsDataURL(selectedFile);
    });
    const response = await fetch('/api/analyze-slip', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ image:dataUrl, mimeType:selectedFile.type }) });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || body.message || 'Analiza nie powiodła się.');
    renderAnalysis(body.analysis || {});
    status.textContent = 'Analiza zakończona. Sprawdź, czy AI poprawnie odczytało wszystkie pozycje.';
  } catch (error) {
    status.textContent = error.message || 'Wystąpił błąd. Spróbuj ponownie.';
  } finally { submit.disabled = false; submit.textContent = 'Przeanalizuj kupon'; }
});

function renderAnalysis(data) {
  if (!data.readable) {
    result.innerHTML = '<div class="slip-card"><h3>Nie udało się odczytać kuponu</h3><p></p></div>';
    result.querySelector('p').textContent = data.summary || 'Prześlij wyraźniejsze zdjęcie.';
    return;
  }
  const score = Number(data.overallScore);
  const scoreHtml = data.overallScore !== null && data.overallScore !== undefined && Number.isFinite(score) ? `<div class="slip-score"><strong>${escapeHtml(score.toFixed(1).replace('.',','))}<small>/10</small></strong><span>${escapeHtml(scoreLabel(score))}</span></div>` : '';
  const selections = Array.isArray(data.selections) ? data.selections : [];
  const list = values => Array.isArray(values) && values.length ? `<ul>${values.map(value=>`<li>${escapeHtml(value)}</li>`).join('')}</ul>` : '<p>Brak wystarczających danych.</p>';
  const verificationBanner = data.verificationMode === 'limited_no_live_sources' ? '<div class="slip-warning"><b>Analiza ograniczona — bez aktualnych źródeł</b><p>Poniżej znajdziesz ocenę konstrukcji każdego typu i możliwe scenariusze wygranej/porażki. Forma, absencje, składy i H2H nie zostały sprawdzone. To nie jest pełna analiza przedmeczowa.</p></div>' : '<div class="slip-info"><b>Tryb analizy: wyszukiwanie aktualnych źródeł</b></div>';
  result.innerHTML = `<article class="slip-card">${verificationBanner}${scoreHtml}<h3>Ocena całego kuponu</h3><p>${escapeHtml(data.summary)}</p><div class="slip-highlights"><div><b>Co przemawia na plus</b>${list(data.couponPositives)}</div><div><b>Co przemawia na minus</b>${list(data.couponNegatives)}</div></div><div class="slip-highlights"><div><b>Najmocniejszy punkt</b><p>${escapeHtml(data.strongestPoint || 'Brak danych')}</p></div><div><b>Największe ryzyko</b><p>${escapeHtml(data.riskiestPoint || 'Brak danych')}</p></div></div><h3>Ocena każdego typu</h3><div class="slip-selections">${selections.map((item,index)=>`<section><div class="slip-selection-head"><b>${index+1}. ${escapeHtml(item.event || 'Zdarzenie')}</b><strong>${item.score == null ? '—' : escapeHtml(item.score+'/10')}</strong></div><p>${escapeHtml([item.market,item.pick,item.odds ? 'kurs '+item.odds : ''].filter(Boolean).join(' · '))}</p><p>${escapeHtml(item.reason)}</p><div class="slip-highlights"><div><b>Na plus</b>${list(item.positives)}</div><div><b>Na minus</b>${list(item.negatives)}</div></div><small>Ryzyko: ${escapeHtml(item.risk || 'nieocenione')}</small></section>`).join('')}</div>${data.missingInformation?.length ? `<h3>Brakujące informacje</h3><ul>${data.missingInformation.map(x=>`<li>${escapeHtml(x)}</li>`).join('')}</ul>` : ''}<p class="small">${escapeHtml(data.limitations || 'Ocena jest orientacyjna i nie stanowi gwarancji wyniku.')}</p><p class="small">Ocena jakości argumentów i ryzyka, nie prognoza pewności wygranej. Nie traktuj jej jako podstawy do zwiększania stawki.</p></article>`;
}
