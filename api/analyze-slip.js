import { failure } from '../src/server/http.js';

export const config = { api: { bodyParser: { sizeLimit: '4mb' } } };

const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return failure(res, 405, 'Dozwolona jest tylko metoda POST.');
  }
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return failure(res, 503, 'Analizator AI nie jest jeszcze skonfigurowany. Administrator musi dodać OPENAI_API_KEY w ustawieniach środowiska Vercel.');

  try {
    const { image, mimeType } = req.body || {};
    if (!ALLOWED_TYPES.has(mimeType) || typeof image !== 'string') return failure(res, 400, 'Prześlij zdjęcie w formacie JPG, PNG lub WEBP.');
    const encoded = image.replace(/^data:[^;]+;base64,/, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || Math.floor(encoded.length * 3 / 4) > MAX_IMAGE_BYTES) return failure(res, 413, 'Zdjęcie jest nieprawidłowe lub przekracza limit 3 MB.');

    const prompt = `Jesteś analitykiem sportowym oceniającym kupony na podstawie przesłanego zrzutu ekranu. Odczytaj WYŁĄCZNIE widoczne na obrazie informacje: dyscyplinę, wydarzenia, rynki, typy, kursy i łączny kurs, jeśli są czytelne. Nie zgaduj nieczytelnych danych. Oceń ryzyko każdego zdarzenia i całego kuponu w skali 1-10, gdzie 10 oznacza relatywnie niższe ryzyko / lepszą jakość argumentów, a 1 bardzo wysokie ryzyko. Ocena nie jest prawdopodobieństwem wygranej. Nie twierdź, że sprawdziłeś aktualną formę, składy, kontuzje ani statystyki, jeśli nie masz do nich danych. Zwróć poprawny JSON bez markdown, zgodny ze schematem: {"readable":boolean,"overallScore":number|null,"summary":string,"selections":[{"event":string,"market":string,"pick":string,"odds":string,"score":number|null,"risk":"niskie"|"umiarkowane"|"wysokie"|"nieocenione","reason":string}],"strongestPoint":string,"riskiestPoint":string,"missingInformation":[string],"limitations":string}. Jeśli obraz nie przedstawia kuponu albo jest nieczytelny, ustaw readable=false, overallScore=null i wyjaśnij w summary. Bądź krytyczny, nie zawyżaj ocen. Nie rekomenduj stawki ani zwiększania zakładu.`;
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.OPENAI_VISION_MODEL || 'gpt-4.1-mini',
        input: [{ role: 'user', content: [
          { type: 'input_text', text: prompt },
          { type: 'input_image', image_url: `data:${mimeType};base64,${encoded}`, detail: 'high' }
        ] }],
        max_output_tokens: 1800
      })
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      console.error('Slip analysis provider error:', response.status, error?.error?.message || 'unknown');
      return failure(res, 502, 'Nie udało się przeanalizować zdjęcia. Spróbuj ponownie za chwilę.');
    }
    const payload = await response.json();
    const raw = (payload.output || []).flatMap(item => item.content || []).filter(item => item.type === 'output_text').map(item => item.text).join('\n');
    if (!raw) return failure(res, 502, 'AI nie zwróciło czytelnej analizy.');
    let analysis;
    try { analysis = JSON.parse(raw.replace(/^```json\s*|\s*```$/g, '')); }
    catch { return failure(res, 502, 'Nie udało się odczytać wyniku analizy. Spróbuj ponownie.'); }
    if (analysis.overallScore !== null && (!Number.isFinite(analysis.overallScore) || analysis.overallScore < 1 || analysis.overallScore > 10)) analysis.overallScore = null;
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ analysis });
  } catch (error) {
    console.error('Slip analysis error:', error);
    return failure(res, 500, 'Wystąpił błąd podczas analizy zdjęcia.');
  }
}
