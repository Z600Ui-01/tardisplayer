// ── 음성 인식(STT) 간편 모드 ──
// 처음 방식 그대로 트랙을 통째로 한 번 보낸 뒤, 조용하다가 시작되는 곳만 다시 들음.
// 빠르지만 대사 중간에 빠진 부분은 남을 수 있음. 꼼꼼한 방식은 stt.js(정밀)
// 설정값(sttEngine, openaiKey, whisperPrompt 등)과 화면 표시는 script.js의 것을 씀

async function transcribeTrack(file, offsetSec) {
    // sttEngine이 'local'이면 localWhisperUrl로, 아니면 OpenAI API로 요청 보내기
    const isLocal = sttEngine === 'local';
    const fetchUrl = isLocal ? localWhisperUrl : 'https://api.openai.com/v1/audio/transcriptions';

    const formData = new FormData();
    formData.append('file', file);
    formData.append('model', 'whisper-1');
    formData.append('response_format', 'verbose_json');
    formData.append('timestamp_granularities[]', 'segment');
    formData.append('timestamp_granularities[]', 'word');
    formData.append('language', 'en');
    if (whisperPrompt) formData.append('prompt', whisperPrompt);

    if (!isLocal) {
        // [OpenAI API 전용]
        formData.append('temperature', '0');
    } else {
        // [로컬 서버 전용] 
    }
    
    const headers = {};
    if (!isLocal) {
        headers['Authorization'] = 'Bearer ' + openaiKey;
    }

    const res = await fetch(fetchUrl, {
        method: 'POST',
        headers: headers,
        body: formData
    });

    // 🚨 응답이 정상이 아니면 강제로 에러 터뜨리기!
    if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        const engineName = isLocal ? '로컬 서버' : 'OpenAI STT';
        throw new Error(`${engineName} 에러 (${res.status}): ${errData.error?.message || '키가 틀렸거나 요금이 부족합니다.'}`);
    }

    const data = await res.json();

    if (!data.segments) {
        console.error('STT 실패:', data);
        return [];
    }

    const raw = data.segments
        .map(seg => {
            // word 타임스탬프로 싱크 보정
            let start = seg.start + offsetSec;
            let end = seg.end + offsetSec;
            if (seg.words && seg.words.length > 0) {
                start = seg.words[0].start + offsetSec;
                end = seg.words[seg.words.length - 1].end + offsetSec;
            }
            return { start, end, text: seg.text.trim(), words: seg.words || [] };
        });

    // ── 환청 거르기 ──
    // 단어가 아니라 말의 모양으로 구분함. 문맥 없이 이름만 읊거나 끝없이 되풀이하면 환청,
    // 문장 속에 들어 있거나 몇 번 외치는 것("The Daleks!", "Exterminate!" 네 번)은 진짜 대사
    let filtered = [];
    let sameCount = 0;
    const plain = text => text.split(/\s+/).map(sttKey).filter(Boolean).join(' ');
    const drop = (seg, why) => console.log(`[간편] ${why}:`, seg.text.slice(0, 80));

    for (const seg of raw) {
        if (!sttKey(seg.text) || seg.end <= seg.start) continue;
        const prev = filtered[filtered.length - 1];
        const now = plain(seg.text);

        // 힌트에 적은 이름을 줄줄이 읊은 경우
        if (sttIsHintEcho(seg.text.split(/\s+/).filter(sttKey).map(word => ({ word, key: sttKey(word) })), whisperPrompt)) {
            drop(seg, '힌트를 읊음');
            continue;
        }
        if (['to be continued', 'thank you for watching', 'thanks for watching'].includes(now)) {
            drop(seg, '환청 문구');
            continue;
        }

        if (prev) {
            const same = now === plain(prev.text);
            // 같은 말이 같은 자리에 두 번 나온 경우
            if (same && Math.abs(seg.start - prev.start) < 0.5) continue;
            // 똑같은 줄이 여덟 번 넘게 이어지면 무한 반복
            sameCount = same ? sameCount + 1 : 0;
            if (sameCount >= 8) {
                drop(seg, '끝없는 반복');
                continue;
            }
            // 앞줄의 끝 시간이 너무 길게 잡혀 겹치면, 대사를 버리지 않고 앞줄의 시간을 줄임
            if (seg.start < prev.end && seg.start > prev.start) prev.end = seg.start;
        }

        // 한 줄 안에서 같은 말이 여덟 번 넘게 되풀이되면 세 번만 남김
        const cut = [];
        const kept = sttTrimLoop(seg.text.split(/\s+/).filter(sttKey).map(word => ({ word, key: sttKey(word), start: seg.start })), cut);
        if (cut.length) {
            drop(seg, '끝없는 반복을 줄임');
            seg.text = kept.map(w => w.word).join(' ');
            seg.words = []; // 아래에서 원래 단어로 되돌아가지 않게
        }
        filtered.push(seg);
    }

// ── 파편화된 세그먼트 강제 병합 (로컬 위스퍼 전용) ──
    if (sttEngine === 'local') {
        let mergedFiltered = [];
        let tempSeg = null;

        for (const seg of filtered) {
            if (!tempSeg) {
                tempSeg = { start: seg.start, end: seg.end, text: seg.text, words: [...(seg.words || [])] };
            } else {
                const textTrimmed = tempSeg.text.trim();
                
                // 1. 끝이 문장 종결 부호인지 확인 (따옴표 포함)
                const endsWithPunc = /[.?!]["']?$|—$|--$|\.\.\.$/.test(textTrimmed);
                // 2. 그 마침표가 영어 호칭, 약어, 또는 이니셜(A. 등)인지 확인
                const isAbbrev = /\b([A-Za-z]|Mr|Mrs|Ms|Dr|Prof|Rev|Capt|Gen|St|Sgt|Lt|Col|Cmdr)["']?\.$/i.test(textTrimmed);
                
                if (endsWithPunc && !isAbbrev) {
                    // 진짜 끝난 문장일 때만 배열에 확정
                    mergedFiltered.push(tempSeg);
                    tempSeg = { start: seg.start, end: seg.end, text: seg.text, words: [...(seg.words || [])] };
                } else {
                    // 덜 끝났으면 현재 세그먼트에 계속 이어 붙임
                    tempSeg.text += ' ' + seg.text;
                    tempSeg.end = seg.end;
                    if (seg.words) tempSeg.words.push(...seg.words);
                }
            }
        }
        if (tempSeg) mergedFiltered.push(tempSeg);
        filtered = mergedFiltered; // 병합된 결과물로 덮어쓰기
    }

    // ── 문장 단위 후처리 ──
    const split = [];
    for (const seg of filtered) {
        // word 데이터가 없으면 쪼갤 수 없으니 그대로
        if (!seg.words || seg.words.length === 0) {
            split.push(seg);
            continue;
        }

        let buf = [];
        let bufStart = seg.start;

        for (let k = 0; k < seg.words.length; k++) {
            const w = seg.words[k];
            buf.push(w);
            
            const wordTrimmed = w.word.trim();
            
            // 1. 현재 단어 조각에 문장 종결 부호가 들어있는지 1차 확인
            const hasSentenceEnd = /[.?!]["']?$|—$|--$|\.\.\.$/.test(wordTrimmed);
const bufDuration = w.end + offsetSec - bufStart;
const forceSplit = bufDuration >= 7;  // 7초 누적되면 강제 분할
            
            if (hasSentenceEnd || forceSplit) {
                // 2. 🌟 핵심: 단어 조각 하나만 보지 않고, "지금까지 버퍼에 모인 전체 텍스트"를 확인
                const currentText = buf.map(b => b.word).join('').trim();
                
                // 3. 모인 텍스트가 호칭이나 이니셜(J. R. R. 등)로 끝났는지 2차 확인
                const endsWithAbbrev = /\b([A-Za-z]|Mr|Mrs|Ms|Dr|Prof|Rev|Capt|Gen|St|Sgt|Lt|Col|Cmdr)["']?\.$/i.test(currentText);
                
                // 약어가 아니라면 진짜로 문장이 끝난 것이므로 쪼개기!
                if (!endsWithAbbrev || forceSplit) {
                    split.push({
                        start: bufStart,
                        end: w.end + offsetSec,
                        text: currentText
                    });
                    
                    bufStart = w.end + offsetSec;
                    buf = [];
                }
            }
        }

        // 버퍼에 남은 단어 처리 (마지막에 마침표 없이 끝난 경우)
        if (buf.length > 0) {
            split.push({
                start: bufStart,
                end: seg.end,
                text: buf.map(b => b.word).join('').trim()
            });
        }
    }

    split.forEach(line => {
        line.text = line.text.replace(/\bcanine\b/gi, 'K9').replace(/\bK-9\b/g, 'K9');
    });
    return split;

}

// ── 여러 트랙 처리 ──
async function transcribeSimple(files) {
    const MAX_SIZE = 25 * 1024 * 1024; // 25MB를 바이트로 계산
    let oversizedFiles = [];

    // 1. OpenAI API를 사용할 때만 25MB 용량 제한을 검사합니다.
    if (sttEngine === 'openai') {
        for (let i = 0; i < files.length; i++) {
            if (files[i].size > MAX_SIZE) {
                // 💡 "n번 파일 [파일명.mp3] (28.0MB)" 형식으로 보기 좋게 수정!
                oversizedFiles.push(`${i + 1}번 파일 [${files[i].name}] (${(files[i].size / 1024 / 1024).toFixed(1)}MB)`);
            }
        }
    }

    // 2. 범인이 있다면 즉시 중단하고 안내
    if (oversizedFiles.length > 0) {
        await openDialog('tooLarge', { files: oversizedFiles });
        
        // 🚨 이름표를 붙여서 에러 던지기! (아래 catch 블록이 알아볼 수 있게)
        throw new Error("FILE_TOO_LARGE"); 
    }

    let allSubs = [];
    let offset = 0;

    for (let i = 0; i < files.length; i++) {
        setStatus('Listening ' + (i + 1) + '/' + files.length, i / files.length);
        const subs = await transcribeTrack(files[i], offset);
        allSubs = allSubs.concat(subs);

        // [추가] 맨 처음이나 장면 전환처럼 조용하다가 시작되는 대사만 다시 듣기 (stt.js)
        try {
            const inTrack = subs.map(s => ({ start: s.start - offset, end: s.end - offset, text: s.text }));
            const found = await sttFillQuiet(files[i], inTrack, {
                ask: askWhisper,
                hint: whisperPrompt,
                parallel: sttEngine === 'local' ? 1 : 6,
                onProgress: r => showStage('second', i + 1, files.length, (i + 0.8 + r * 0.2) / files.length)
            });
            if (found.length) {
                console.log(`[${files[i].name}] 조용한 곳 뒤에서 찾은 대사 ${found.length}줄`, found);
                allSubs = allSubs.concat(found.map(l => ({ ...l, start: l.start + offset, end: l.end + offset }))).sort((a, b) => a.start - b.start);
            }
        } catch (e) {
            console.warn('조용한 곳 다시 듣기를 건너뜀:', e);
        }

        // 이 트랙의 실제 길이를 구해서 다음 오프셋에 반영
        const duration = await getAudioDuration(files[i]);
        offset += duration;

        // // 🚨 OpenAI 서버가 과부하 걸리지 않게 2.5초 쉬어주기 (Rate Limit 방어)
        // if (i < files.length - 1) {
        //     await new Promise(resolve => setTimeout(resolve, 2500));
        // }
    }

    setStatus('Listening Complete', 1);
    return allSubs;
}
