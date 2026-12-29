// ── 음성 인식(STT): 두 번 듣고 합쳐서 빠진 대사 줄이기 ──
//
// 위스퍼는 음악이나 효과음이 깔리면 대사를 통째로 건너뛸 때가 있음.
// 자르는 위치를 바꿔서 들으면 놓치는 곳이 달라지므로, 이렇게 처리함.
//   1. 오디오를 조용한 곳에서 짧게 잘라 듣는다
//   2. 소리는 나는데 대사가 비었거나 결과가 이상한 곳만 골라, 다르게 잘라 다시 듣는다
//   3. 두 결과를 단어 단위로 맞춰 보고, 한쪽만 들은 대사도 살린다
// 전체를 두 번 들으면 시간이 두 배로 걸려서, 의심스러운 곳만 다시 듣는다.
// 이 파일은 듣기와 합치기만 맡고, 화면과 번역은 script.js가 맡음.

const STT = {
    RATE: 16000,            // 위스퍼가 쓰는 음질
    FIRST: [18, 28],        // 18~28초 사이의 가장 조용한 곳에서 자름
    AGAIN: [8, 14],         // 다시 들을 때는 짧게 잘라야 음악에 묻힌 대사를 잡음
    HOLE: 3,                // 이만큼(초) 비어 있으면 다시 들음
    RETRY: 3                // 한 조각이 실패했을 때 다시 시도하는 횟수
};

// 소리가 없을 때 위스퍼가 자주 지어내는 문장. 한쪽만 들었을 때만 지움
const STT_GHOSTS = [
    'thank you', 'thanks for watching', 'thank you for watching', 'thank you very much',
    'please subscribe', 'subscribe', 'to be continued', 'you', 'so', 'bye',
    'transcription by castingwords', 'subtitles by the amaraorg community'
];

// ── 오디오 준비 ──
async function sttDecode(file) {
    const ctx = new OfflineAudioContext(1, 1, STT.RATE); // 16kHz로 바꿔 줌
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    const mono = new Float32Array(buf.length);
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
        const d = buf.getChannelData(ch);
        for (let i = 0; i < d.length; i++) mono[i] += d[i] / buf.numberOfChannels;
    }
    return mono;
}

// 0.1초마다의 소리 크기
function sttLoudness(pcm) {
    const step = STT.RATE / 10;
    const out = new Float32Array(Math.ceil(pcm.length / step));
    for (let n = 0; n < out.length; n++) {
        let sum = 0;
        const end = Math.min(pcm.length, (n + 1) * step);
        for (let i = n * step; i < end; i++) sum += pcm[i] * pcm[i];
        out[n] = Math.sqrt(sum / Math.max(1, end - n * step));
    }
    return out;
}

// 가장 조용한 곳에서 자르기
function sttWindows(loud, total, [min, max]) {
    const cuts = [];
    let from = 0;
    while (total - from > max) {
        let best = from + max, low = Infinity;
        for (let t = from + min; t <= from + max; t += 0.1) {
            const n = Math.round(t * 10);
            let level = 0;
            for (let k = -2; k <= 2; k++) level += loud[n + k] || 0;
            if (level < low) { low = level; best = t; }
        }
        cuts.push(best);
        from = best;
    }
    return [0, ...cuts].map((s, i) => [s, cuts[i] ?? total]);
}

function sttWav(pcm, gain = 1) {
    const view = new DataView(new ArrayBuffer(44 + pcm.length * 2));
    const str = (p, s) => { for (let i = 0; i < s.length; i++) view.setUint8(p + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); view.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVEfmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, STT.RATE, true); view.setUint32(28, STT.RATE * 2, true);
    view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    str(36, 'data'); view.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) {
        view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i] * gain)) * 32767, true);
    }
    return new Blob([view.buffer], { type: 'audio/wav' });
}

// ── 응답을 단어 목록으로 ──
const sttKey = w => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// [로컬] whisper.cpp는 단어가 아니라 조각(token)을 줌. 앞에 공백이 있으면 새 단어
function sttJoinTokens(tokens) {
    const out = [];
    for (const t of tokens) {
        if (typeof t.start !== 'number') return [];
        if (!out.length || /^\s/.test(t.word)) out.push({ word: t.word, start: t.start, end: t.end });
        else { out.at(-1).word += t.word; out.at(-1).end = Math.max(out.at(-1).end, t.end); }
    }
    return out;
}

function sttWords(data, from, length, dropped, hint = '') {
    const list = [];
    for (const seg of data.segments || []) {
        // *music*, [door opens], (laughs) 같은 소리 설명은 대사가 아님
        const text = seg.text.replace(/\*[^*]*\*|\[[^\]]*\]|\([^)]*\)|♪/g, ' ').replace(/\s+/g, ' ').trim();
        if (/^((background |upbeat |dramatic )?(music|applause|laughter|laughs|silence|screams?( of( the)?)?|explosion)( playing)?[\s.,!]*)+$/i.test(text)) continue;
        const start = Math.max(0, seg.start), end = Math.min(length, seg.end);
        if (!sttKey(text) || end <= start) continue;

        // 위스퍼 스스로 "말소리가 아닌 것 같고 자신도 없다"고 한 부분
        if (seg.no_speech_prob > 0.6 && seg.avg_logprob < -1) {
            dropped.push({ time: from + start, text, why: '말소리 아님' });
            continue;
        }

        const words = text.split(' ').filter(sttKey);
        // 힌트를 읊은 환청은 다른 대사와 섞이기 전에 여기서 거름
        if (sttIsHintEcho(words.map(word => ({ word, key: sttKey(word) })), hint)) {
            dropped.push({ time: from + start, text, why: '힌트를 읊음' });
            continue;
        }
        // 실제 단어 시간이 있으면 쓰고, 없거나 개수가 안 맞으면 글자 수로 나눔
        let timed = seg.words ? sttJoinTokens(seg.words)
            : (data.words || []).filter(w => (w.start + w.end) / 2 >= seg.start && (w.start + w.end) / 2 < seg.end);
        timed = timed.filter(w => sttKey(w.word));
        const real = timed.length === words.length;
        const size = words.reduce((n, w) => n + w.length + 2, 0);
        let pos = 0;
        const made = words.map((word, i) => {
            const a = start + (end - start) * pos / size;
            pos += word.length + 2;
            const b = start + (end - start) * pos / size;
            return real
                ? { word, key: sttKey(word), start: from + timed[i].start, end: from + Math.min(length, Math.max(timed[i].end, timed[i].start + 0.05)) }
                : { word, key: sttKey(word), start: from + a, end: from + b };
        });

        // 말이 될 수 없는 속도로 같은 말이 이어지면 반복 환청. 몇 번만 남김
        list.push(...sttTrimLoop(made, dropped));
    }
    return list;
}

// 반복은 통째로 지우지 않고 줄이기만 함. "Exterminate!"를 여러 번 외치는 건 진짜 대사
function sttTrimLoop(words, dropped) {
    const LIMIT = 8;
    for (let size = 1; size <= 6; size++) {
        for (let i = 0; i + size * (LIMIT + 1) <= words.length; i++) {
            let n = 1;
            while (i + size * (n + 1) <= words.length &&
                words.slice(i, i + size).every((w, k) => w.key === words[i + size * n + k].key)) n++;
            if (n > LIMIT) {
                const cut = words.splice(i + size * 3, size * (n - 3));
                dropped.push({ time: cut[0].start, text: cut.slice(0, 12).map(w => w.word).join(' ') + '…', why: `${n}번 반복` });
            }
        }
    }
    return words;
}

// ── 두 결과 맞춰 보기 ──
// 같은 단어의 짝 찾기 (시간이 비슷한 것끼리만)
function sttPairs(a, b) {
    const n = a.length, m = b.length, width = m + 1;
    const same = (i, j) => a[i].key === b[j].key && Math.abs(a[i].start - b[j].start) < 6;
    const best = new Uint16Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            best[i * width + j] = same(i, j)
                ? best[(i + 1) * width + j + 1] + 1
                : Math.max(best[(i + 1) * width + j], best[i * width + j + 1]);
        }
    }
    const pairs = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
        if (same(i, j)) pairs.push([i++, j++]);
        else if (best[(i + 1) * width + j] >= best[i * width + j + 1]) i++;
        else j++;
    }
    return pairs;
}

function sttIsGhost(words) {
    return STT_GHOSTS.includes(words.map(w => w.key).join(' '));
}

// 힌트에 적은 이름을 읊기만 한 경우 (힌트 환청). 이름이 든 진짜 대사는 건드리지 않음
//   지움: "TARDIS, Time Lord, Gallifrey," / "Dalek, Davros, Cyberman"
//   남김: "The Daleks!" / "Sarah! Leela!" / "Davros created the Daleks."
function sttIsHintEcho(words, hintText) {
    if (!hintText) return false;
    const plain = t => t.split(/\s+/).map(sttKey).filter(Boolean).join(' ');
    const names = hintText.split(',').map(plain).filter(Boolean);
    const text = words.map(w => w.word ?? w.key).join(' ');
    const said = text.split(/[,.]/).map(plain).filter(Boolean);
    if (said.length >= 3 && said.filter(t => names.includes(t)).length >= said.length - 1) return true;
    const all = words.map(w => w.key).join(' ');
    return words.length >= 4 && (' ' + names.join(' ') + ' ').includes(' ' + all + ' ');
}

function sttMerge(a, b, hintText, dropped) {
    const text = ws => ws.map(w => w.word).join(' ');
    const out = [];
    const pairs = [...sttPairs(a, b), [a.length, b.length]];
    let i = 0, j = 0;
    for (const [pi, pj] of pairs) {
        const x = a.slice(i, pi), y = b.slice(j, pj);
        const next = a[pi];
        for (const block of sttChoose(x, y)) {
            const why = sttIsHintEcho(block, hintText) ? '힌트를 읊음'
                : sttIsGhost(block) ? '한쪽만 들은 환청'
                : sttIsSeam(block, out, next) ? '이음매 중복' : '';
            if (why) dropped.push({ time: block[0].start, text: text(block), why });
            else out.push(...block);
        }
        if (next) out.push(sttPunct(next, a[pi + 1], b[pj]));
        i = pi + 1; j = pj + 1;
    }
    return out;
}

// 1차가 문장 부호를 빠뜨려 여러 문장이 붙었으면 2차의 부호를 빌려 옴
function sttPunct(word, after, other) {
    const missing = !/[.,?!;:\-…]["'”’]?$/.test(word.word) && /[.?!]$/.test(other.word);
    const newSentence = !after || /^["'“‘]?\p{Lu}/u.test(after.word);
    return missing && newSentence ? { ...word, word: word.word + other.word.slice(-1) } : word;
}

// 두 결과가 다른 곳에서 무엇을 남길지 정하기
function sttChoose(x, y) {
    if (!x.length || !y.length) return [x, y].filter(z => z.length);
    // 시간이 겹치지 않으면 서로 다른 대사이므로 둘 다 살림
    const flat = z => z.map(w => w.key).join('');
    if (flat(x) !== flat(y)) {
        if (x.at(-1).end + 0.5 < y[0].start) return [x, y];
        if (y.at(-1).end + 0.5 < x[0].start) return [y, x];
    }
    // 같은 자리를 다르게 들었으면 1차를 쓰되, 2차가 훨씬 많이 들었으면 2차
    return [y.length > x.length * 1.4 + 0.5 ? y : x];
}

// 앞뒤 대사 사이에 들어갈 틈이 없는 한두 단어는 잘린 자리에서 생긴 중복
function sttIsSeam(block, out, next) {
    const prev = out.at(-1);
    if (block.length <= 3) {
        const keys = block.map(w => w.key).join(' ');
        if (keys === out.slice(-block.length).map(w => w.key).join(' ') && block[0].start - prev.end < 0.3) return true;
        if (next && block.length === 1 && next.key === keys && next.start - block[0].end < 0.3) return true;
    }
    if (block.length > 2 || !prev || !next) return false;
    return next.start - prev.end < 0.12 * block.length;
}

// ── 비어 있는 곳 찾기 ──
function sttHoles(words, loud, total) {
    const sorted = [...loud].sort((p, q) => p - q);
    const level = Math.max(0.004, sorted[Math.floor(sorted.length * 0.5)] * 0.35); // 말소리로 볼 만한 크기
    const holes = [];
    let end = 0;
    for (const w of [...words, { start: total, end: total }]) {
        if (w.start - end >= STT.HOLE) {
            const part = loud.slice(Math.ceil(end * 10), Math.floor(w.start * 10));
            if (part.filter(v => v > level).length >= 10) holes.push([end, w.start]);
        }
        end = Math.max(end, w.end);
    }
    return holes;
}

// 다시 들을 구간 고르기: 비어 있는 곳 + 문장 부호 없이 뭉개진 곳
function sttSpots(words, windows, loud, total) {
    const spots = sttHoles(words, loud, total).map(([s, e]) => [Math.max(0, s - 2), Math.min(total, e + 2)]);
    for (const [s, e] of windows) {
        const inside = words.filter(w => w.start >= s && w.start < e);
        if (inside.length >= 15 && inside.filter(w => /[.?!]["'”’]?$/.test(w.word)).length * 25 < inside.length) {
            spots.push([Math.max(0, s - 4), Math.min(total, e - 4)]);
        }
    }
    spots.sort((p, q) => p[0] - q[0]);
    // 가까운 곳은 한 번에 듣기 (위스퍼는 짧게 보내도 30초 분량만큼 일하므로 조각 수를 줄임)
    const joined = [];
    for (const [s, e] of spots) {
        const last = joined.at(-1);
        if (last && (s < last[1] || e - last[0] <= STT.AGAIN[1])) last[1] = Math.max(last[1], e);
        else joined.push([s, e]);
    }
    return joined.flatMap(([s, e]) =>
        sttWindows(loud.slice(Math.floor(s * 10)), e - s, STT.AGAIN).map(([p, q]) => [s + p, s + q]));
}

// 앞뒤로 아무 말도 없는데 혼자 떠 있는 "Thank you." 같은 환청
function sttIsLoneGhost(words, n, dropped) {
    let a = n, b = n;
    while (a > 0 && words[a].start - words[a - 1].end < 1.5) a--;
    while (b < words.length - 1 && words[b + 1].start - words[b].end < 1.5) b++;
    const group = words.slice(a, b + 1);
    const alone = (a === 0 || words[a].start - words[a - 1].end > 5) && (b === words.length - 1 || words[b + 1].start - words[b].end > 5);
    if (!alone || group.length > 6 || !sttIsGhost(group)) return false;
    if (n === a) dropped.push({ time: group[0].start, text: group.map(w => w.word).join(' '), why: '혼자 떠 있는 환청' });
    return true;
}

// ── 단어를 자막 줄로 묶기 ──
function sttLines(words) {
    const ABBR = /\b(Mr|Mrs|Ms|Dr|Prof|Rev|Capt|Gen|St|Sgt|Lt|Col|Cmdr|[A-Z])\.$/;
    const isEnd = w => /[.?!…]["'”’]?$/.test(w) && !ABBR.test(w) && !/(\.\.\.|…)$/.test(w);
    const lines = [];
    let buf = [];
    const flush = () => {
        if (buf.length) lines.push({ start: buf[0].start, end: buf.at(-1).end, text: buf.map(w => w.word).join(' ') });
        buf = [];
    };
    words.forEach((w, i) => {
        if (buf.length && w.start - buf.at(-1).end > 1.2) flush(); // 쉬었다 말하면 새 줄
        buf.push(w);
        const next = words[i + 1];
        const text = buf.map(v => v.word).join(' ');
        const long = w.end - buf[0].start;
        if (isEnd(w.word)) {
            // "Yes. Yes."처럼 아주 짧은 말은 바로 이어지면 한 줄로
            if (text.length > 14 || !next || next.start - w.end > 0.25) flush();
        } else if (long > 7.5 || text.length > 105 || ((long > 5.5 || text.length > 80) && /[,;:]$/.test(w.word))) flush();
    });
    flush();

    // 문장 끝 몇 단어만 다음 줄로 넘어갔으면 앞줄에 붙이기
    for (let i = 0; i + 1 < lines.length; i++) {
        const a = lines[i], b = lines[i + 1];
        if (/[.?!…]["'”’]?$/.test(a.text) || b.start - a.end > 0.6) continue;
        const tail = b.text.match(/^(\S+(?: \S+){0,4}?[.?!])(?: (.*))?$/);
        if (!tail || tail[1].endsWith('...') || a.text.length + tail[1].length > 125) continue;
        const cut = b.start + (b.end - b.start) * tail[1].length / b.text.length;
        a.text += ' ' + tail[1];
        a.end = cut;
        if (tail[2]) { b.text = tail[2]; b.start = cut; }
        else lines.splice(i + 1, 1);
    }

    // 너무 빨리 사라지지 않게, 그리고 다음 줄과 겹치지 않게
    lines.forEach((l, i) => {
        const next = lines[i + 1];
        l.end = Math.max(l.end, l.start + 1.2);
        if (next) l.end = Math.max(l.start + 0.1, Math.min(l.end, next.start - 0.01));
    });
    return lines;
}

// ── 한 트랙 듣기 ──
// ask(wav, hint)     : 위스퍼에 보내고 응답(JSON)을 받아오는 함수 (script.js)
// onProgress(0~1, 단계) : 진행 상황. 단계는 'first'(듣기), 'second'(의심스러운 곳 다시 듣기)
// parallel           : 동시에 보낼 개수 (로컬은 1)
async function sttTranscribe(file, { ask, hint = '', onProgress = () => {}, parallel = 1 }) {
    const pcm = await sttDecode(file);
    const total = pcm.length / STT.RATE;
    const loud = sttLoudness(pcm);
    const dropped = [];

    const listen = async ([from, to], boost) => {
        const part = pcm.subarray(Math.round(from * STT.RATE), Math.round(to * STT.RATE));
        if (part.length < STT.RATE * 0.2) return [];
        let gain = 1;
        if (boost) { // 다시 들을 때는 작은 소리를 키움
            let sum = 0;
            for (const v of part) sum += v * v;
            gain = Math.min(8, Math.max(1, 0.08 / (Math.sqrt(sum / part.length) + 1e-6)));
        }
        const wav = sttWav(part, gain);
        for (let tries = 1; ; tries++) {
            try {
                return sttWords(await ask(wav, hint), from, to - from, dropped, hint);
            } catch (e) {
                if (e.fatal || tries >= STT.RETRY) throw e; // 키 오류 등은 바로 알림
                await new Promise(r => setTimeout(r, 1500 * tries));
            }
        }
    };

    // 여러 조각을 동시에 보내고 순서대로 돌려받기
    const listenAll = async (windows, boost, tick) => {
        const heard = [];
        let cursor = 0, done = 0;
        tick(0);
        await Promise.all(Array.from({ length: parallel }, async () => {
            while (cursor < windows.length) {
                const n = cursor++;
                heard[n] = await listen(windows[n], boost);
                tick(++done / windows.length);
            }
        }));
        return heard;
    };

    const first = sttWindows(loud, total, STT.FIRST);
    let words = (await listenAll(first, false, r => onProgress(r * 0.8, 'first'))).flat();

    // 의심스러운 곳만 다시 듣고 합치기
    const spots = sttSpots(words, first, loud, total);
    const again = await listenAll(spots, true, r => onProgress(0.8 + r * 0.2, 'second'));
    spots.forEach(([from, to], n) => {
        const inside = w => (w.start + w.end) / 2 >= from && (w.start + w.end) / 2 < to;
        words = [
            ...words.filter(w => (w.start + w.end) / 2 < from),
            ...sttMerge(words.filter(inside), again[n], hint, dropped),
            ...words.filter(w => (w.start + w.end) / 2 >= to)
        ];
    });
    words = words.filter((w, n) => !sttIsLoneGhost(words, n, dropped));
    onProgress(1, 'second');
    return { lines: sttLines(words), dropped };
}

// ── 간편 모드용: 조용하다가 시작되는 대사만 다시 듣기 ──
// 위스퍼는 조용하거나 음악만 나오다가 말이 시작되면 그 구간을 통째로 건너뛰곤 함.
// (맨 처음, 새 파트의 시작, 장면 전환) 자막이 비어 있는데 소리가 나는 곳만,
// 소리가 시작되는 지점부터 짧게 잘라 다시 들음. 나머지 자막은 건드리지 않음
function sttQuietStarts(lines, loud, total) {
    const HOLE = 4;
    const sorted = [...loud].sort((p, q) => p - q);
    const level = Math.max(0.004, sorted[Math.floor(sorted.length * 0.5)] * 0.35);
    const found = [];
    let end = 0;
    for (const next of [...lines, { start: total, end: total }]) {
        if (next.start - end >= HOLE) {
            let a = Math.ceil(end * 10), b = Math.floor(next.start * 10);
            while (a < b && loud[a] <= level) a++; // 앞뒤의 조용한 부분은 빼기
            while (b > a && loud[b - 1] <= level) b--;
            if (b - a >= 10) {
                const from = Math.max(end, a / 10 - 0.4), to = Math.min(total, next.start + 0.3, b / 10 + 0.4);
                found.push(...sttWindows(loud.slice(Math.floor(from * 10)), to - from, STT.AGAIN).map(([p, q]) => [from + p, from + q, end, next.start]));
            }
        }
        end = Math.max(end, next.end);
    }
    return found;
}

// lines: 이 트랙의 자막(트랙 안 시간). 새로 찾은 줄만 돌려줌
async function sttFillQuiet(file, lines, { ask, hint = '', onProgress = () => {}, parallel = 1 }) {
    const pcm = await sttDecode(file);
    const total = pcm.length / STT.RATE;
    const loud = sttLoudness(pcm);
    const spots = sttQuietStarts(lines, loud, total);
    const heard = [];
    let cursor = 0, done = 0;
    await Promise.all(Array.from({ length: parallel }, async () => {
        while (cursor < spots.length) {
            const n = cursor++;
            const [from, to, after, before] = spots[n];
            onProgress(done / spots.length);
            try {
                const data = await ask(sttWav(pcm.subarray(Math.round(from * STT.RATE), Math.round(to * STT.RATE))), hint); // 이름을 바로 듣도록 힌트를 함께 보냄
                heard[n] = sttWords(data, from, to - from, [], hint).filter(w => w.start >= after - 0.1 && (w.start + w.end) / 2 < before);
            } catch (e) {
                console.warn('다시 듣기 실패 (기존 자막은 그대로 씀):', e.message);
                heard[n] = [];
            }
            done++;
        }
    }));
    // 바로 앞뒤 자막에 이미 있는 말은 빼기
    const near = (t, w) => lines.some(l => Math.abs(l.start - w.start) < 3 && sttKeyText(l.text).startsWith(t) || Math.abs(l.end - w.end) < 3 && sttKeyText(l.text).endsWith(t));
    const same = (a, b) => { // 이어진 두 조각이 같은 말을 두 번 들은 경우
        const [p, q] = [sttKeyText(a.text), sttKeyText(b.text)];
        return b.start - a.start < 5 && (p === q || p.startsWith(q + ' ') || p.endsWith(' ' + q));
    };
    return sttLines(heard.flat())
        .filter((l, i, all) => i === 0 || !same(all[i - 1], l))
        .filter(l => !STT_GHOSTS.includes(sttKeyText(l.text)) && !near(sttKeyText(l.text), l))
        .filter(l => !sttIsHintEcho(l.text.split(' ').map(word => ({ word, key: sttKey(word) })), hint))
        .map(l => { // 말이 나오기 전의 조용한 부분까지 자막이 떠 있지 않게
            let start = l.start;
            while (start < l.end - 0.8 && (loud[Math.floor(start * 10)] || 0) < 0.004) start += 0.1;
            return { ...l, start };
        });
}

const sttKeyText = text => text.split(/\s+/).map(sttKey).filter(Boolean).join(' ');

if (typeof module !== 'undefined') module.exports = { sttFillQuiet, sttQuietStarts, STT, sttWords, sttMerge, sttLines, sttWindows, sttLoudness, sttHoles, sttTranscribe, sttTrimLoop, sttIsHintEcho };
