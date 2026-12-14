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

    const prompt = `Jesteś analitykiem sportowym. Odczytaj z obrazu WYŁĄCZNIE widoczne dane kuponu: dyscyplinę, wydarzenia, rynki, typy, kursy i łączny kurs. Następnie użyj Google Search do sprawdzenia aktualnych informacji dla KAŻDEGO rozpoznanego wydarzenia. Priorytet źródeł: oficjalne strony lig/klubów, wiarygodne serwisy statystyczne i uznane media sportowe. Ustal datę i godzinę sprawdzenia.

Dla każdego wydarzenia sprawdź:
1) aktualną formę drużyn (ostatnie 5 spotkań, wyniki i istotne statystyki) oraz formę zawodników ważnych dla danego rynku;
2) kontuzje, zawieszenia i absencje kluczowych graczy, podając status (potwierdzony brak / wątpliwy / dostępny), bez zgadywania;
3) bezpośrednie mecze (maksymalnie 5 ostatnich, daty i wyniki), z zastrzeżeniem gdy H2H ma małą wartość prognostyczną;
4) przewidywane lub potwierdzone składy, rotacje, ograniczenia minut i obciążenie terminarzem. Wyraźnie odróżniaj skład potwierdzony od przewidywanego.

Nie uznawaj starego artykułu za aktualną informację. Weryfikuj daty publikacji. Jeżeli nie znajdziesz wiarygodnego potwierdzenia, wpisz "brak potwierdzonych danych" i dodaj temat do missingInformation. Nie wymyślaj statystyk, kontuzji, składów, wyników ani źródeł. Jeśli wydarzenie jest zbyt odległe, zakończone albo nie da się go jednoznacznie zidentyfikować, oznacz odpowiednie sekcje jako niezweryfikowane. Nie przedstawiaj przewidywanego składu jako oficjalnego.

NAJWAŻNIEJSZA ZASADA: analizuj przede wszystkim KAŻDY TYP ODDZIELNIE, a nie kupon jako całość. Każdemu typowi poświęć osobną, pełną ocenę: sprawdź, czy statystyki, forma, absencje, H2H i składy rzeczywiście wspierają dokładnie ten rynek i tę linię. Nie obniżaj ani nie podwyższaj oceny typu tylko dlatego, że jest częścią AKO, ma wysoki kurs lub na kuponie są inne zdarzenia. Nie skupiaj podsumowania na łącznym kursie ani na tym, czy całe AKO wejdzie. Dla KAŻDEGO typu obowiązkowo podaj osobno: score od 1 do 10, positives (2-4 konkretne argumenty na plus), negatives (2-4 konkretne argumenty na minus; jeśli brak danych, napisz to wprost) oraz reason z krótkim wnioskiem. Ocena 1/10 oznacza bardzo słabe podstawy / wysokie ryzyko, a 10/10 bardzo mocne podstawy / relatywnie niższe ryzyko — nigdy pewność wygranej. Nie pomijaj argumentów przeciw tylko po to, by ocena wyglądała lepiej. Na końcu oceń cały kupon osobno: overallScore 1-10, couponPositives (co przemawia na plus dla zestawu), couponNegatives (co przemawia na minus, w tym kumulacja ryzyka i zależności między zdarzeniami) oraz summary. Ocena kuponu nie może być prostą średnią ocen typów; uwzględnij łączny efekt ryzyka. Jeśli typ dotyczy zawodnika (np. punkty, zbiórki, asysty), analizuj przede wszystkim jego minuty, rolę, ostatnią formę, matchup i przewidywany skład. Jeśli dotyczy drużyny lub meczu, analizuj odpowiednie statystyki zespołowe i kontekst spotkania. Dopiero na końcu dodaj krótką, pomocniczą ocenę całego kuponu, uwzględniającą łączny efekt ryzyka. Ocena każdego typu i kuponu jest skalą jakości argumentów/ryzyka 1-10, a nie prawdopodobieństwem wygranej. Bądź krytyczny, nie zawyżaj ocen i nie rekomenduj stawek ani zwiększania zakładu.

Zwróć poprawny JSON bez markdown, zgodny ze schematem:
{"readable":boolean,"checkedAt":string|null,"overallScore":number|null,"summary":string,"couponPositives":[string],"couponNegatives":[string],"selections":[{"event":string,"market":string,"pick":string,"odds":string,"score":number|null,"risk":"niskie"|"umiarkowane"|"wysokie"|"nieocenione","positives":[string],"negatives":[string],"reason":string,"teamForm":{"home":string,"away":string,"playerForm":string,"sources":[{"title":string,"url":string}]},"injuriesAbsences":[{"team":string,"player":string,"status":"potwierdzony brak"|"wątpliwy"|"dostępny"|"brak potwierdzonych danych","detail":string,"sourceUrl":string}],"headToHead":{"matches":[{"date":string,"result":string}],"assessment":string,"sourceUrl":string|null},"lineupsRotations":{"status":"potwierdzony"|"przewidywany"|"niezweryfikowany","home":string,"away":string,"rotationNotes":string,"sourceUrls":[string]}}],"strongestPoint":string,"riskiestPoint":string,"missingInformation":[string],"limitations":string,"sources":[{"title":string,"url":string}],"searchSuggestions":string|null}.
Jeśli obraz nie przedstawia kuponu albo jest nieczytelny, ustaw readable=false, overallScore=null i wyjaśnij w summary.`;

    const model = process.env.GEMINI_VISION_MODEL || DEFAULT_MODEL;
    const makeGeminiRequest = (modelName, promptText, useSearch) => fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`,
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
              { text: promptText },
              { inline_data: { mime_type: mimeType, data: encoded } }
            ]
          }],
          ...(useSearch ? { tools: [{ google_search: {} }] } : {}),
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.2,
            maxOutputTokens: 3500
          }
        })
      }
    );

    let response = await makeGeminiRequest(model, prompt, true);
    let usedFallback = false;

    // If Search grounding or the primary model has exhausted its free quota,
    // retry once with a separate free-tier vision model without web grounding.
    // The fallback prompt explicitly prevents claims of live verification.
    if (response.status === 429 || response.status === 403) {
      const fallbackModel = process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.1-flash-lite';
      if (fallbackModel !== model) {
        const fallbackPrompt = prompt
          .replace('Następnie użyj Google Search do sprawdzenia aktualnych informacji dla KAŻDEGO rozpoznanego wydarzenia.', 'W tym trybie NIE masz dostępu do wyszukiwarki ani aktualnych danych. Nie twierdź, że sprawdziłeś bieżące informacje.')
          + '\\n\\nTRYB AWARYJNY — ANALIZA MA BYĆ NADAL KONKRETNA. Nie masz internetu, więc nie wymyślaj formy, statystyk, kontuzji, składów, H2H ani źródeł. Jednak NIE zwracaj pustych argumentów i NIE oznaczaj całej analizy jako bezużytecznej. Dokładnie odczytaj każde zdarzenie, rynek, linię, typ i kurs ze zdjęcia. Dla każdego typu napisz 2–4 KONKRETNE plusy wynikające z konstrukcji rynku i dokładnego warunku wygranej. Napisz 2–4 KONKRETNE minusy i scenariusze porażki, dopasowane do konkretnego rynku; nie używaj przykładów mechanicznie. Nie opieraj ich na wymyślonych statystykach. Jeśli szczegółu nie da się odczytać, wskaż dokładnie czego brakuje. Dla każdego typu ustaw score ostrożnie w przedziale 4–6/10, chyba że sam odczytany rynek ma oczywiście skrajnie wysokie ryzyko; wyjaśnij, że jest to ocena konstrukcji typu przy braku aktualnych danych, a nie ocena formy. Dla kuponu oceń kumulację ryzyka i liczbę zdarzeń. W polach teamForm, injuriesAbsences, headToHead i lineupsRotations wpisz jasno „niezweryfikowane — tryb awaryjny bez dostępu do aktualnych źródeł”; nie zostawiaj ich pustych. W missingInformation wymień konkretne dane, których brak uniemożliwia pełną ocenę. W limitations napisz wyraźnie, że to analiza warunków rynku i scenariuszy, bez bieżącej weryfikacji. Nie podawaj fikcyjnych linków ani źródeł.';
        const fallbackResponse = await makeGeminiRequest(fallbackModel, fallbackPrompt, false);
        if (fallbackResponse.ok) {
          response = fallbackResponse;
          usedFallback = true;
          console.warn('Slip analysis used quota fallback model:', fallbackModel);
        } else {
          console.error('Slip analysis fallback model error:', fallbackResponse.status);
        }
      }
    }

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
    const grounding = payload.candidates?.[0]?.groundingMetadata || {};
    const sourceChunks = (grounding.groundingChunks || []).filter(chunk => chunk.web?.uri).map(chunk => ({ title: chunk.web.title || chunk.web.uri, url: chunk.web.uri }));
    analysis.sources = Array.isArray(analysis.sources) ? analysis.sources : sourceChunks;
    analysis.searchSuggestions = grounding.searchEntryPoint?.renderedContent || null;
    analysis.verificationMode = usedFallback ? 'limited_no_live_sources' : 'live_search';
    if (usedFallback) {
      analysis.checkedAt = null;
      analysis.limitations = 'TRYB OGRANICZONY: AI odczytało kupon i oceniło logikę rynku oraz możliwe scenariusze, ale nie miało dostępu do bieżących źródeł. Forma, absencje, składy i H2H nie są zweryfikowane. Nie traktuj tej oceny jako pełnej analizy przedmeczowej.';
      analysis.missingInformation = [...new Set([...(Array.isArray(analysis.missingInformation) ? analysis.missingInformation : []), 'Brak bieżącej weryfikacji formy i statystyk', 'Brak potwierdzenia kontuzji i zawieszeń', 'Brak potwierdzonych składów i rotacji', 'Brak aktualnego sprawdzenia H2H'])];
      for (const item of Array.isArray(analysis.selections) ? analysis.selections : []) {
        item.positives = Array.isArray(item.positives) && item.positives.length ? item.positives : ['Brak konkretnych argumentów na plus — model nie podał ich rzetelnie, więc nie dopisujemy ich na siłę.'];
        item.negatives = Array.isArray(item.negatives) && item.negatives.length ? item.negatives : ['Brak bieżących danych o formie, składzie i absencjach; nie da się potwierdzić, czy warunki typu są spełnione.'];
        item.risk = item.risk || 'nieocenione';
      }
    }
    return res.status(200).json({ analysis });
  } catch (error) {
    console.error('Slip analysis error:', error);
    return failure(res, 500, 'Wystąpił błąd podczas analizy zdjęcia.');
  }
}
