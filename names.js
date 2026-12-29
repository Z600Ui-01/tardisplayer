// ── 인물 이름 통일 ──
// 듣기가 끝나고 번역하기 전에 한 번 실행됨.
//   1. 자막에서 이름으로 보이는 단어를 앞뒤 대사와 함께 모음
//   2. Claude에게 한 번만 물어서 같은 이름끼리 묶고, 철자와 한국어 표기를 정함
//   3. 영어 자막을 고치고, 한국어 표기는 모든 번역 묶음에 함께 보냄 (nameGuide)
//
// 프롬프트(음성 인식 힌트)에 있는 이름이 항상 정답임. Claude의 답이 달라도 코드에서 그 철자로 맞춤.
// 실패해도 자막 생성은 그대로 진행됨.

let nameGuide = ''; // 번역 프롬프트 뒤에 붙는 이름 표

const namePlain = w => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// 프롬프트에 적힌 이름. "Bernice Summerfield"는 통째로도, 한 단어씩도 정답으로 침
function nameKnown(hintText) {
    const known = new Map(); // 소문자 → 올바른 철자
    for (const item of hintText.split(',').map(s => s.trim()).filter(Boolean)) {
        for (const word of [item, ...item.split(/\s+/)]) {
            if (namePlain(word).length > 1 && !/^(the|of|and)$/i.test(word)) known.set(namePlain(word), word);
        }
    }
    return known;
}

// 이름으로 보이는 단어 모으기: 문장 중간에서 대문자로 시작하는 단어
function nameCandidates(subs) {
    const found = new Map();
    const add = (word, line) => {
        if (!found.has(word)) found.set(word, { count: 0, lines: [] });
        const item = found.get(word);
        item.count++;
        if (item.lines.length < 2) item.lines.push(line);
    };
    const each = (line, use) => {
        let first = true;
        for (const raw of subs[line].text.split(/\s+/)) {
            const word = raw.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '').replace(/['’]s$/, '');
            if (word.length > 1) use(word, first);
            first = /[.?!…:"“”]$/.test(raw);
        }
    };
    const names = new Set();
    subs.forEach((_, i) => each(i, (word, first) => {
        if (!first && /^\p{Lu}\p{Ll}/u.test(word) && !/['’]/.test(word)) names.add(word);
    }));
    // 문장 맨 앞이나 소문자로 나온 것도 함께 셈 (lamb처럼 진짜 단어일 수 있어 따로 보여 줌)
    const lower = new Set([...names].map(n => n.toLowerCase()));
    subs.forEach((_, i) => each(i, word => { if (names.has(word) || lower.has(word)) add(word, i); }));
    return found;
}

async function unifyNames(subs) {
    nameGuide = '';
    const known = nameKnown(whisperPrompt);
    const found = nameCandidates(subs);
    if (!found.size) return subs;

    const list = [...found].sort((a, b) => b[1].count - a[1].count).slice(0, 150).map(([word, { count, lines }]) =>
        `${word} (${count}번)\n` + lines.map(i => '  - ' + [subs[i - 1], subs[i], subs[i + 1]].filter(Boolean).map(s => s.text).join(' / ').slice(0, 180)).join('\n')
    ).join('\n');

    const ask = `닥터후 오디오 드라마 자막에서 이름의 철자를 통일하려고 해. 음성 인식이 같은 이름을 여러 철자로 잘못 적었을 수 있어.

[정답 이름] 이 철자가 항상 옳음
${whisperPrompt}

[한국어 표기 지침] 여기에 표기가 있으면 그대로 따름
${claudeSystemPrompt}

[자막에서 이름으로 보이는 단어와 나온 대사]
${list}

규칙:
- 인물, 종족, 장소의 고유한 이름만 고름. 나라, 요일, 직함처럼 흔한 단어는 뺌.
- 소리가 비슷하고 문맥상 같은 대상일 때만 한 이름으로 묶음.
- 정답 이름과 같은 대상이면 to는 반드시 정답 이름의 철자로 씀. 복수형은 s만 붙임.
- 정답 이름에 없으면 자막에 나온 철자 중 가장 알맞은 것을 to로 씀. 새 철자를 지어내지 않음.
- 그 단어가 한 번이라도 진짜 단어 뜻(예: lamb = 양)으로 쓰였으면 from에 넣지 않음. 확실하지 않으면 넣지 않음.
- 서로 다른 인물을 하나로 합치지 않음.
- 고칠 철자가 없는 이름도 kr을 통일하기 위해 from을 빈 배열로 넣음.

JSON 배열로만 답함: [{"from":["잘못된 철자"],"to":"통일할 철자","kr":"한국어 표기"}]`;

    try {
        const res = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': anthropicKey,
                'anthropic-version': '2023-06-01',
                'anthropic-dangerous-direct-browser-access': 'true'
            },
            body: JSON.stringify({ model: 'claude-sonnet-4-6', max_tokens: 4096, messages: [{ role: 'user', content: ask }] })
        });
        if (!res.ok) throw new Error('응답 ' + res.status);
        const text = (await res.json()).content[0].text;
        applyNames(subs, JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)), known, found);
    } catch (e) {
        console.warn('이름 통일을 건너뜀 (자막은 그대로 진행):', e.message);
    }
    return subs;
}

// Claude의 답을 그대로 믿지 않고, 규칙에 맞는 것만 적용
function applyNames(subs, groups, known, found) {
    const fix = new Map(), guide = new Map();
    const right = word => { // 프롬프트에 있는 이름이면 그 철자 (복수형 포함)
        const key = namePlain(word);
        if (known.has(key)) return known.get(key);
        if (key.endsWith('s') && known.has(key.slice(0, -1))) return known.get(key.slice(0, -1)) + 's';
        return null;
    };
    for (const g of groups) {
        if (typeof g?.to !== 'string' || !Array.isArray(g.from)) continue;
        const to = right(g.to) ?? g.to.trim();
        // 프롬프트에도 자막에도 없는 철자는 지어낸 것
        if (!right(g.to) && !to.split(/\s+/).every(w => found.has(w))) continue;
        for (const from of g.from) {
            if (from === to || !found.has(from)) continue;
            if (right(from) && namePlain(from) !== namePlain(to)) continue; // 정답 이름은 다른 이름으로 바꾸지 않음
            fix.set(from, to);
        }
        if (typeof g.kr === 'string' && /[가-힣]/.test(g.kr)) guide.set(to, g.kr.trim());
    }
    if (fix.size) {
        const words = [...fix.keys()].sort((a, b) => b.length - a.length).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        const find = new RegExp(`(?<![\\p{L}\\p{N}])(${words.join('|')})(?![\\p{L}\\p{N}])`, 'gu');
        for (const s of subs) s.text = s.text.replace(find, w => fix.get(w));
        console.log('이름 철자 통일:', [...fix].map(([a, b]) => `${a} → ${b}`).join(', '));
    }
    for (const wrong of fix.keys()) guide.delete(wrong); // 고쳐서 사라진 철자는 표에서도 뺌
    if (guide.size) {
        nameGuide = '\n- Name Spelling: Always write these names exactly like this in Korean: '
            + [...guide].map(([en, kr]) => `${en}=${kr}`).join(', ') + '.';
        console.log('이름 한국어 표기:', [...guide].map(([en, kr]) => `${en}=${kr}`).join(', '));
    }
}
