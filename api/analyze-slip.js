import { failure } from '../src/server/http.js';

export const config = { api: { bodyParser: { sizeLimit: '4mb' } } };

const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return failure(res, 405, 'Dozwolona jest tylko metoda POST.');
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return failure(res, 503, 'Analizator AI wymaga konfiguracji. Dodaj GEMINI_API_KEY w ustawieniach środowiska Vercel.');
  }

  try {
    const { image, mimeType } = req.body || {};
    if (!ALLOWED_TYPES.has(mimeType) || typeof image !== 'string') {
      return failure(res, 400, 'Prześlij zdjęcie w formacie JPG, PNG lub WEBP.');
    }

    const encoded = image.replace(/^data:[^;]+;base64,/, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || Math.floor(encoded.length * 3 / 4) > MAX_IMAGE_BYTES) {
      return failure(res, 413, 'Zdjęcie jest nieprawidłowe lub przekracza limit 3 MB.');
    }

    const prompt = `Jesteś analitykiem sportowym oceniającym kupony na podstawie przesłanego zrzutu ekranu. Odczytaj WYŁĄCZNIE widoczne na obrazie informacje: dyscyplinę, wydarzenia, rynki, typy, kursy i łączny kurs, jeśli są czytelne. Nie zgaduj nieczytelnych danych. Oceń ryzyko każdego zdarzenia i całego kuponu w skali 1-10, gdzie 10 oznacza relatywnie niższe ryzyko / lepszą jakość argumentów, a 1 bardzo wysokie ryzyko. Ocena nie jest prawdopodobieństwem wygranej. Nie twierdź, że sprawdziłeś aktualną formę, składy, kontuzje ani statystyki, jeśli nie masz do nich danych. Zwróć poprawny JSON bez markdown, zgodny ze schematem: {"readable":boolean,"overallScore":number|null,"summary":string,"selections":[{"event":string,"market":string,"pick":string,"odds":string,"score":number|null,"risk":"niskie"|"umiarkowane"|"wysokie"|"nieocenione","reason":string}],"strongestPoint":string,"riskiestPoint":string,"missingInformation":[string],"limitations":string}. Jeśli obraz nie przedstawia kuponu albo jest nieczytelny, ustaw readable=false, overallScore=null i wyjaśnij w summary. Bądź krytyczny, nie zawyżaj ocen. Nie rekomenduj stawki ani zwiększania zakładu.`;

    const model = process.env.GEMINI_VISION_MODEL || DEFAULT_MODEL;
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'x-goog-api-key': apiKey,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [
              { text: prompt },
              { inline_data: { mime_type: mimeType, data: encoded } }
            ]
          }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.2,
            maxOutputTokens: 1800
          }
        })
      }
    );

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      const message = error?.error?.message || 'unknown';
      console.error('Slip analysis Gemini error:', response.status, message);
      if (response.status === 429) {
        return failure(res, 429, 'Darmowy limit analiz AI został chwilowo wykorzystany. Spróbuj ponownie później.');
      }
      if (response.status === 400 || response.status === 403) {
        return failure(res, 502, 'Usługa Gemini nie przyjęła żądania. Sprawdź konfigurację klucza Gemini API i dostępność darmowego limitu.');
      }
      return failure(res, 502, 'Nie udało się przeanalizować zdjęcia. Spróbuj ponownie za chwilę.');
    }

    const payload = await response.json();
    const raw = (payload.candidates || [])
      .flatMap(candidate => candidate.content?.parts || [])
      .filter(part => typeof part.text === 'string')
      .map(part => part.text)
      .join('\n');

    if (!raw) {
      console.error('Slip analysis Gemini returned no text:', payload?.promptFeedback?.blockReason || 'empty response');
      return failure(res, 502, 'AI nie zwróciło czytelnej analizy. Spróbuj ponownie.');
    }

    let analysis;
    try {
      analysis = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
    } catch {
      console.error('Slip analysis Gemini returned invalid JSON.');
      return failure(res, 502, 'Nie udało się odczytać wyniku analizy. Spróbuj ponownie.');
    }

    if (analysis.overallScore !== null && (!Number.isFinite(analysis.overallScore) || analysis.overallScore < 1 || analysis.overallScore > 10)) {
      analysis.overallScore = null;
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ analysis });
  } catch (error) {
    console.error('Slip analysis error:', error);
    return failure(res, 500, 'Wystąpił błąd podczas analizy zdjęcia.');
  }
}
