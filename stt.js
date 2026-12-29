// ── 음성 인식(STT): 두 번 듣고 합쳐서 빠진 대사 줄이기 ──
//
// 위스퍼는 음악이나 효과음이 깔리면 대사를 통째로 건너뛸 때가 있음.
// 자르는 위치를 바꿔서 들으면 놓치는 곳이 달라지므로, 이렇게 처리함.
//   1. 오디오를 조용한 곳에서 짧게 잘라 듣는다 (1차)
//   2. 다른 위치에서 잘라 한 번 더 듣는다 (2차)
//   3. 두 결과를 단어 단위로 맞춰 보고, 한쪽만 들은 대사도 살린다
//   4. 소리는 나는데 비어 있는 곳은 그 부분만 다시 듣는다
// 이 파일은 듣기와 합치기만 맡고, 화면과 번역은 script.js가 맡음.

const STT = {
    RATE: 16000,            // 위스퍼가 쓰는 음질
    FIRST: [18, 28],        // 1차: 18~28초 사이의 가장 조용한 곳에서 자름
    SECOND: [10, 18],       // 2차: 10~18초 사이에서 자름
    HOLE: 2,                // 이만큼(초) 비어 있으면 다시 들음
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

// 가장 조용한 곳에서 자르기. avoid: 1차에서 자른 위치 (2차는 그 근처를 피함)
function sttWindows(loud, total, [min, max], avoid = []) {
    const cuts = [];
    let from = 0;
    while (total - from > max) {
        let best = from + max, low = Infinity;
        for (let t = from + min; t <= from + max; t += 0.1) {
            const n = Math.round(t * 10);
            let level = 0;
            for (let k = -2; k <= 2; k++) level += loud[n + k] || 0;
            if (avoid.some(a => Math.abs(a - t) < 2)) level = level * 3 + 0.01;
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

function sttWords(data, from, length, dropped) {
    const list = [];
    for (const seg of data.segments || []) {
        // *music*, [door opens], (laughs) 같은 소리 설명은 대사가 아님
        const text = seg.text.replace(/\*[^*]*\*|\[[^\]]*\]|\([^)]*\)|♪/g, ' ').replace(/\s+/g, ' ').trim();
        if (/^((background |upbeat |dramatic )?(music|applause|laughter|laughs|silence|screams?|explosion)( playing)?[\s.,!]*)+$/i.test(text)) continue;
        const start = Math.max(0, seg.start), end = Math.min(length, seg.end);
        if (!sttKey(text) || end <= start) continue;

        // 위스퍼 스스로 "말소리가 아닌 것 같고 자신도 없다"고 한 부분
        if (seg.no_speech_prob > 0.6 && seg.avg_logprob < -1) {
            dropped.push({ time: from + start, text, why: '말소리 아님' });
            continue;
        }

        const words = text.split(' ').filter(sttKey);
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

// 힌트에 적은 이름을 순서대로 읊기만 한 경우 (힌트 환청)
function sttIsHintEcho(words, hintText) {
    if (!hintText || words.length < 4) return false;
    const hint = ' ' + hintText.split(/[\s,]+/).map(sttKey).filter(Boolean).join(' ') + ' ';
    return hint.includes(' ' + words.map(w => w.key).join(' ') + ' ');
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
        if (next) out.push(next);
        i = pi + 1; j = pj + 1;
    }
    return out;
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
// onProgress(0~1, 단계) : 진행 상황. 단계는 'first'(1차 듣기), 'second'(2차 듣기), 'holes'(빈 곳 다시 듣기)
// parallel           : 동시에 보낼 개수 (로컬은 1)
async function sttTranscribe(file, { ask, hint = '', onProgress = () => {}, parallel = 1 }) {
    const pcm = await sttDecode(file);
    const total = pcm.length / STT.RATE;
    const loud = sttLoudness(pcm);
    const dropped = [];

    const listen = async ([from, to], withHint, boost) => {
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
                return sttWords(await ask(wav, withHint ? hint : ''), from, to - from, dropped);
            } catch (e) {
                if (e.fatal || tries >= STT.RETRY) throw e; // 키 오류 등은 바로 알림
                await new Promise(r => setTimeout(r, 1500 * tries));
            }
        }
    };

    const first = sttWindows(loud, total, STT.FIRST);
    const second = sttWindows(loud, total, STT.SECOND, first.map(w => w[1]));
    // 힌트는 1차에만 넣음. 2차까지 넣으면 힌트를 읊는 환청을 가려낼 수 없음
    const all = first.length + second.length;
    let done = 0;
    const listenAll = async (windows, withHint, stage) => {
        const heard = [];
        let cursor = 0;
        onProgress(done / all * 0.9, stage);
        await Promise.all(Array.from({ length: parallel }, async () => {
            while (cursor < windows.length) {
                const n = cursor++;
                heard[n] = await listen(windows[n], withHint);
                onProgress(++done / all * 0.9, stage); // 마지막 10%는 빈 곳 다시 듣기 몫
            }
        }));
        return heard.flat();
    };
    const a = await listenAll(first, true, 'first');
    const b = await listenAll(second, false, 'second');
    let words = sttMerge(a, b, hint, dropped);

    // 비어 있는 곳만 다시 듣기
    const holes = sttHoles(words, loud, total);
    for (const [n, [from, to]] of holes.entries()) {
        onProgress(0.9 + 0.1 * n / holes.length, 'holes');
        for (let s = from; s < to; s += 25) {
            const e = Math.min(to, s + 25);
            const found = (await listen([Math.max(0, s - 0.5), Math.min(total, e + 0.5)], false, true))
                .filter(w => w.start >= s - 0.2 && w.end <= e + 0.2);
            if (!found.length || sttIsGhost(found)) continue;
            words = [...words, ...found].sort((p, q) => p.start - q.start);
        }
    }
    onProgress(1, 'holes');
    return { lines: sttLines(words), dropped };
}

if (typeof module !== 'undefined') module.exports = { STT, sttWords, sttMerge, sttLines, sttWindows, sttLoudness, sttHoles, sttTranscribe, sttTrimLoop, sttIsHintEcho };
