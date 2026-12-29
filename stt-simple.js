// ── 음성 인식(STT) 간편 모드 ──
// 누락 체크를 넣기 전의 처음 방식. 트랙을 통째로 한 번만 보내서 빠르지만,
// 음악에 묻힌 대사가 빠지거나 필터가 진짜 대사를 지울 수 있음. 꼼꼼한 방식은 stt.js(정밀)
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

    // 중복/밀림 필터
    let filtered = [];

    // 필터링 파이프라인 분리
    if (sttEngine === 'local') {
        // ── [로컬 전용] 강력한 연속 환청(루프) 제거 필터 ──
        let repeatCount = 0;
        for (let i = 0; i < raw.length; i++) {
            const seg = raw[i];
            if (!seg.text || seg.end <= seg.start) continue;

            if (filtered.length > 0) {
                const prev = filtered[filtered.length - 1];
                const cleanCurrent = seg.text.replace(/[^a-zA-Z]/g, '').toLowerCase();
                const cleanPrev = prev.text.replace(/[^a-zA-Z]/g, '').toLowerCase();

                if (cleanCurrent === cleanPrev) {
                    repeatCount++;
                    // 똑같은 문장이 3번 이상 연속으로 들어오면 환청 루프로 간주하고 버림
                    if (repeatCount >= 2) {
                        console.log('🚨 [로컬] 무한 루프 환청 차단:', seg.text);
                        continue; 
                    }
                } else {
                    repeatCount = 0; 
                }
                if (seg.start < prev.end - 0.5) continue;
            }
            filtered.push(seg);
        }
    } else {
        // ── [API 전용] 기존 중복/밀림 필터 ──
        for (let i = 0; i < raw.length; i++) {
            const seg = raw[i];
            if (!seg.text) continue;
            if (seg.end <= seg.start) continue;
            if (filtered.length > 0) {
                const prev = filtered[filtered.length - 1];
                if (seg.text === prev.text && Math.abs(seg.start - prev.start) < 2) continue;
                if (seg.start < prev.end - 0.5) continue;
                if (seg.text === prev.text && seg.start < prev.end + 5) continue;
            }
            filtered.push(seg);
        }
    }

    filtered.forEach(seg => {
        seg.text = seg.text
            .replace(/\bcanine\b/gi, 'K9')
            .replace(/\bK-9\b/g, 'K9');
    });

    filtered.forEach(seg => {
    // 같은 글자 8번 이상 연속 → 3번으로 줄이기
    seg.text = seg.text
        .replace(/(.)\1{7,}/gi, '$1$1$1');

    // 단어 연속 반복 8번 이상 → 제거
    seg.text = seg.text
        .replace(/(\b\w+\b)(?:\s+\1){7,}/gi, '')
        .replace(/([\uAC00-\uD7A3])\1{7,}/g, '')
        .trim();
    
    // 구문 반복 8번 이상 → 제거
    seg.text = seg.text
        .replace(/(.{4,}?[.!?])\s*(\1\s*){7,}/gi, '')
        .trim();

    // 동일 구문 반복 환청 감지 (숫자 제거 후 같은 구문이 5번 이상 반복)
    const stripped = seg.text.replace(/\d+/g, '').trim();
    const phrases = stripped.split(/[,.]/).map(s => s.trim()).filter(s => s.length > 0);
    if (phrases.length >= 5) {
        const unique = new Set(phrases);
        if (unique.size <= 2) {
            console.log('구문 반복 환청 제거:', seg.text.slice(0, 50) + '...');
            seg.text = '';
        }
    }
});

filtered = filtered.filter(seg => seg.text.length > 0);

    // ── 프롬프트 환청 필터 ──
const promptWords = new Set(
    whisperPrompt.toLowerCase()
        .split(/[,\s.;]+/)
        .filter(w => w.length > 0)
);

filtered = filtered.filter(seg => {
    const words = seg.text.split(/\s+/)
        .map(w => w.toLowerCase().replace(/[.,!?'"]/g, ''))
        .filter(w => w.length > 0);
    
    if (words.length === 0) return false;
    
    // 1. 프롬프트 단어 비율 체크
    // 정확 매칭 우선, 부분 매칭은 w가 4글자 이상이고 pw를 포함할 때만
    const promptHits = words.filter(w => {
        if (promptWords.has(w)) return true;
        if (w.length >= 5) {
            for (const pw of promptWords) {
                if (pw.length >= 4 && w.includes(pw)) return true;
            }
        }
        return false;
    }).length;
    const ratio = promptHits / words.length;
    
    // 짧은 segment(3단어 이하)는 우연 매치 위험이 커서 80% 이상일 때만 제거
    const threshold = words.length <= 3 ? 0.8 : 0.6;
    if (ratio >= threshold && promptHits >= 2) {
        console.log('프롬프트 환청 제거 (비율 ' + Math.round(ratio*100) + '%):', seg.text.slice(0, 80));
        return false;
    }
    
    // 2. 짧은 구절 반복 감지 (1~4단어 패턴이 4회 이상 반복)
    let repetitionFound = false;
    for (let patternLen = 1; patternLen <= 4 && !repetitionFound; patternLen++) {
        if (words.length < patternLen * 4) continue;
        for (let start = 0; start < patternLen; start++) {
            const pattern = words.slice(start, start + patternLen).join(' ');
            let repeats = 1;
            for (let i = start + patternLen; i + patternLen <= words.length; i += patternLen) {
                if (words.slice(i, i + patternLen).join(' ') === pattern) {
                    repeats++;
                } else {
                    break;
                }
            }
            if (repeats >= 4) {
                console.log('반복 환청 제거 (' + repeats + '회, "' + pattern + '"):', seg.text.slice(0, 80));
                repetitionFound = true;
                break;
            }
        }
    }
    if (repetitionFound) return false;
    
    return true;
});

    // ── 환청 블랙리스트 ──
    filtered = filtered.filter(seg => {
    const hallucinationBlacklist = [
    'to be continued',
    'thank you for watching',
    'the end',
    'end',
    ];
    const cleaned = seg.text.trim().toLowerCase().replace(/[.,!?]+$/, '');
    if (hallucinationBlacklist.includes(cleaned)) {
        console.log('환청 제거:', seg.text);
        return false;
    }
    return true;
    });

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
