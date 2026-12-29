// 저장 상태 추적 변수
let isUnsaved = false; 

// 탭 닫기 / 새로고침 방지 (브라우저 기본 알림)
window.addEventListener('beforeunload', (e) => {
    if (isUnsaved) {
        e.preventDefault();
        e.returnValue = ''; // 크롬 등 최신 브라우저 필수 설정
    }
});

// ── 캡처 기능 ──
document.getElementById('screenshotBtn').addEventListener('click', () => {
    const target = document.querySelector('.window');
    const originalBorder = target.style.border;
    target.style.border = 'none';

    html2canvas(target, {
        backgroundColor: '#FAF4E8',
        scale: 2,
        useCORS: true,
        logging: false,
        allowTaint: true,
        onclone: (doc, el) => el.classList.add('is-capturing') // 캡처 전용 버튼 모양 (key.css)
    }).then(async c => {
        target.style.border = originalBorder;
        const defaultName = 'capture_' + Date.now();
        const fileName = await openDialog('fileName', { name: defaultName, ext: '.png' });
        if (fileName === null) return;
        const link = document.createElement('a');
        link.download = (fileName || defaultName) + '.png';
        link.href = c.toDataURL('image/png');
        link.click();
    }).catch(() => {
        target.style.border = originalBorder;
        openDialog('captureFailed');
    });
});

// ── 초기화 및 이벤트 리스너 ──
const audio = document.getElementById('audioPlayer');
const progressBar = document.getElementById('progressBar');
const progressFill = document.getElementById('progressFill');
const progressThumb = document.getElementById('progressThumb');
const timeCurrent = document.getElementById('timeCurrent');
const timeTotal = document.getElementById('timeTotal');
const btnPlay = document.getElementById('btnPlay');
const playIcon = document.getElementById('playIcon');
const btnBack = document.getElementById('btnBack');
const btnFwd = document.getElementById('btnFwd');
const audioInput = document.getElementById('audioInput');
const audioIcon = document.getElementById('audioIcon');
const captureIcon = document.getElementById('captureIcon');

// ── 프롬프트 ──
// 항상 쓰이는 핵심 고유명사 (고정)
const coreVocab = `TARDIS, Time Lord, Gallifrey, Sonic Screwdriver, Jelly Baby, Dalek, Davros, Cyberman, Sontaran, Zygon, The Master, Missy, Rassilon,`;
// 에피소드마다 바꿔주는 전용 고유명사 (인물 이름, 행성 이름 등)
const episodeVocab = '';
// 컴패니언 이름
const campanionVocab = `Charley, C'rizz, Sarah, Leela, Romana, K9, Adric, brigadier, Lethbridge-Stewart, Irving Braxiatel, Ace, Bernice Summerfield, `;
// Whisper 프롬프트는 에피소드별 고유명사가 있으면 그것도 포함, 없으면 핵심 고유명사 + 컴패니언 이름만
let whisperPrompt = episodeVocab ? `${coreVocab}, ${episodeVocab}, ${campanionVocab}` : `${coreVocab}, ${campanionVocab}`;
//모달에서 보여주는 용도
const defaultWhisperDisplay = `[핵심 고유명사]\n${coreVocab}\n\n[컴패니언]\n${campanionVocab}\n\n[에피소드 전용]\n${episodeVocab}`;

function displayToPrompt(text) {
    return text.replace(/\[.*?\]/g, '').split(/[,\n]+/).map(s => s.trim()).filter(s => s.length > 0).join(', ');
}

let claudeSystemPrompt = `You are an expert subtitle translator for Doctor Who audio dramas. Translate English to Korean.
Follow these rules strictly:
- Tone & Relationship: Use natural, conversational Korean reflecting the characters' personalities.
- The Doctor -> Companion: Use informal language (반말/Banmal). For others, adjust appropriately by context.
- Companion -> The Doctor: Use polite/formal language (존댓말/Jondaetmal) unless in highly specific or emotional situations.
- Supporting Characters: Apply Banmal or Jondaetmal correctly based on their hierarchy and relationships.
- Villains: Use an appropriately sinister or arrogant tone fitting for villains.
- Emotion & Nuance: Prioritize emotional delivery and context over literal, word-for-word translation.
- British Humor: Adapt British humor, idioms, and puns wittily into natural Korean.
- Proper Nouns: Maintain terms like 타디스(TARDIS), 소닉 스크류드라이버(Sonic Screwdriver), 달렉(Dalek), 마스터(Master), 젤리베이비(Jelly Baby).
- Never translate "you" as "선생님". Use "당신", or omit naturally as Korean often does.
- When "Doctor" refers to the Doctor (the main character), always translate as "닥터", never "닥터님", "선생님", or "박사님".
- Multiple Speakers: If multiple speakers share a single subtitle number, separate their lines using a slash (/).
- STRICT FORMATTING: Maintain a strict 1:1 mapping between input and output numbers. NEVER merge or split numbers.
- OUTPUT FORMAT: You must ONLY output in the "Number|Translated Text" format. No intro, no outro, no extra text.`;

// ── Whisper STT ──
// 잘라 듣기, 두 결과 합치기, 환청 거르기는 stt.js가 맡고 여기서는 위스퍼에 보내기만 함
const LOCAL_STT_MODEL = 'large-v3-turbo'; // 로컬 서버에 띄워 둘 모델 (실제 모델은 서버를 켤 때 정해짐)
const OPENAI_STT_MODEL = 'whisper-1';     // OpenAI가 2027년 2월 26일에 종료 예정. 시간 정보를 주는 후속 모델이 없음

async function askWhisper(wav, hint) {
    // sttEngine이 'local'이면 localWhisperUrl로, 아니면 OpenAI API로 요청 보내기
    const isLocal = sttEngine === 'local';
    const fetchUrl = isLocal ? localWhisperUrl : 'https://api.openai.com/v1/audio/transcriptions';

    const formData = new FormData();
    formData.append('file', wav, 'audio.wav');
    formData.append('model', isLocal ? LOCAL_STT_MODEL : OPENAI_STT_MODEL);
    formData.append('response_format', 'verbose_json');
    formData.append('timestamp_granularities[]', 'segment');
    formData.append('timestamp_granularities[]', 'word');
    formData.append('language', 'en');
    if (hint) formData.append('prompt', hint);
    if (!isLocal) formData.append('temperature', '0');

    const headers = {};
    if (!isLocal) headers['Authorization'] = 'Bearer ' + openaiKey;

    const res = await fetch(fetchUrl, { method: 'POST', headers, body: formData });

    // 🚨 응답이 정상이 아니면 강제로 에러 터뜨리기!
    if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        const engineName = isLocal ? '로컬 서버' : 'OpenAI STT';
        const error = new Error(`${engineName} 에러 (${res.status}): ${errData.error?.message || '키가 틀렸거나 요금이 부족합니다.'}`);
        // 잠깐 붐비는 경우(429, 5xx)만 다시 시도하고, 키나 잔액 문제는 바로 알림
        error.fatal = !(res.status === 429 || res.status >= 500) || errData.error?.code === 'insufficient_quota';
        throw error;
    }

    const data = await res.json();
    if (!data.segments) {
        const error = new Error('위스퍼 응답에 시간 정보가 없습니다: ' + JSON.stringify(data).slice(0, 200));
        error.fatal = true;
        throw error;
    }
    return data;
}

// ── 생성 단계 표시 (헤더) ──
const STAGES = {
    first: 'Listening',              // 듣기
    second: 'Finding Missed Lines',  // 의심스러운 곳만 다시 듣기
    names: 'Matching Names',         // 이름 통일
    translate: 'Translating',
    retry: 'Retrying'                // 빠진 번역 채우기
};

function showStage(stage, now, all, ratio) {
    setStatus(stage === 'names' ? STAGES.names : `${STAGES[stage]} ${now}/${all}`, ratio);
}

// ── 여러 트랙 처리 ──
async function transcribeAll(files) {
    if (sttMode === 'simple') return transcribeSimple(files); // 간편 (stt-simple.js)

    // 정밀 (stt.js)
    let allSubs = [];
    let offset = 0;

    for (let i = 0; i < files.length; i++) {
        const show = (ratio, stage) => showStage(stage, i + 1, files.length, (i + ratio) / files.length);
        show(0, 'first');

        const { lines, dropped } = await sttTranscribe(files[i], {
            ask: askWhisper,
            hint: whisperPrompt,
            parallel: sttEngine === 'local' ? 1 : 6,
            onProgress: show
        });
        // 필터가 지운 말은 개발자 도구(F12)의 Console에서 확인할 수 있음
        if (dropped.length) console.log(`[${files[i].name}] 지운 말 ${dropped.length}개`, dropped);

        for (const line of lines) {
            allSubs.push({
                start: line.start + offset,
                end: line.end + offset,
                text: line.text.replace(/\bcanine\b/gi, 'K9').replace(/\bK-9\b/g, 'K9')
            });
        }

        // 이 트랙의 실제 길이를 구해서 다음 오프셋에 반영
        offset += await getAudioDuration(files[i]);
    }

    setStatus('Listening Complete', 1);
    return allSubs;
}

// ── 오디오 길이 구하기 ──
function getAudioDuration(file) {
    return new Promise(resolve => {
        const tmpAudio = new Audio();
        tmpAudio.src = URL.createObjectURL(file);
        tmpAudio.addEventListener('loadedmetadata', () => {
            resolve(tmpAudio.duration);
            URL.revokeObjectURL(tmpAudio.src);
        });
    });
}

// ── Claude 번역 ──
async function translateSubtitles(subs) {
    const batchSize = 25;
    const PARALLEL = 4; // 동시에 번역할 묶음 수. 묶음끼리는 서로 영향을 주지 않음
    let translatedCount = 0;
    let restUntil = 0;  // 요청이 너무 많다고 하면 모두 이 시각까지 쉼
    let stopped = false; // 키 오류가 나면 남은 묶음을 보내지 않음

    const translateBatch = async i => {
        const batch = subs.slice(i, i + batchSize);
        const numberedLines = batch.map((s, j) => (i + j + 1) + '|' + s.text).join('\n---\n');
        const expectedCount = batch.length;

        let attempts = 0;
        let busy = 0; // 붐벼서 거절된 횟수. 번역 실패로 세지 않음
        let success = false;

        while (attempts < 3 && !success && !stopped) {
            attempts++;
            try {
                while (Date.now() < restUntil) await new Promise(r => setTimeout(r, 500));
                const userMsg = attempts === 1
                    ? '다음 자막을 한국어로 번역해.\n규칙: 각 번호는 ---로 구분된 독립된 대사임. 번호 하나당 번역 결과도 정확히 하나. 절대 합치지 말 것. 번호|번역 형식으로만 응답.\n총 ' + expectedCount + '개 번호를 빠짐없이 출력할 것.\n\n' + numberedLines
                    : '다음 자막을 한국어로 번역해.\n\n⚠️ 중요: 이전 시도에서 번호가 밀리는 오류가 발생함.\n- 입력 번호와 출력 번호가 반드시 1:1 대응해야 함\n- 예시: 입력이 5|Hello 이면 출력도 반드시 5|안녕\n- 두 줄을 합쳐서 번역하지 말 것\n- 총 ' + expectedCount + '개 전부 출력할 것\n- 번호|번역 형식으로만 응답\n\n' + numberedLines;

                const res = await fetch('https://api.anthropic.com/v1/messages', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-api-key': anthropicKey,
                        'anthropic-version': '2023-06-01',
                        'anthropic-dangerous-direct-browser-access': 'true'
                    },
                    body: JSON.stringify({
                        model: 'claude-sonnet-4-6',
                        //model: 'claude-3-5-haiku-latest', 
                        max_tokens: 4096,
                        
                        // 프롬프트 캐싱 적용 (배열 형태로 변경 후 cache_control 추가)
                        system: [
                            {
                                type: "text",
                                text: claudeSystemPrompt + nameGuide, // 이름 표는 names.js
                                cache_control: { type: "ephemeral" }
                            }
                        ],
                        messages: [{ role: 'user', content: userMsg }]
                    })
                });


                // 🚨 API 에러 감지!
                if (!res.ok) {
                    const errData = await res.json().catch(() => ({}));
                   const status = res.status;
                 const msg = errData.error?.message || '키 오류 또는 문제 발생';
                 const error = new Error(`Anthropic 에러 (${status}): ${msg}`);
                 error.busy = status === 429 || status >= 500;
                 throw error;
                }

                const data = await res.json();
                const text = data.content[0].text;
                const parsed = [];
                text.split('\n').filter(l => l.match(/^\d+\|/)).forEach(line => {
                    const match = line.match(/^(\d+)\|(.+)/);
                    if (match) {
                        const idx = parseInt(match[1]) - 1;
                        if (idx >= 0 && idx < subs.length) {
                            const translated = match[2].trim();
                            if (translated.length > subs[idx].text.length * 3) {
                                console.warn('합쳐진 번역 의심:', idx + 1, translated);
                            } else {
                                subs[idx].kr = translated;
                                parsed.push(idx);
                            }
                        }
                    }
                });

                if (parsed.length !== expectedCount && attempts < 3) {
                    console.warn('개수 불일치:', parsed.length + '/' + expectedCount, '재시도');
                    batch.forEach((_, j) => { delete subs[i + j].kr; });
                    continue;
                }

                const batchIndices = batch.map((_, j) => i + j);
                const missing = batchIndices.filter(idx => !parsed.includes(idx));

                if (missing.length === 0) {
                    success = true;
                } else if (attempts < 3) {
                    console.warn('배치 재시도 (누락 ' + missing.length + '개), 시도 ' + (attempts + 1));
                    batch.forEach((_, j) => { delete subs[i + j].kr; });
                    continue;
                } else {
                    success = true;
                }
            } catch (err) {
                  console.error('번역 배치 실패:', i, err);
                  if (err.message.includes('401') || err.message.includes('403')) {
                      stopped = true;
                      throw err; 
                  }
                  if (err.busy && busy < 6) { // 5초, 10초, 20초, 30초… 쉬었다가 다시
                      restUntil = Math.max(restUntil, Date.now() + Math.min(30, 5 * 2 ** busy) * 1000);
                      busy++;
                      attempts--;
                      continue;
                  }
                  if (attempts >= 3) success = true;
                  else await new Promise(r => setTimeout(r, 2000 * attempts)); // 잠깐 붐빌 때는 쉬었다가 다시
                }
        }
        translatedCount += batch.length;
        showStage('translate', translatedCount, subs.length, translatedCount / subs.length);
    };

    showStage('translate', 0, subs.length, 0);
    const starts = subs.map((_, n) => n).filter(n => n % batchSize === 0);
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
        while (starts.length && !stopped) await translateBatch(starts.shift());
    }));

    // 최종 누락분 재시도
    const missed = subs.filter(s => !s.kr);
    if (missed.length > 0) {
        const batchSize = 25;
        for (let i = 0; i < missed.length; i += batchSize) {
            const batch = missed.slice(i, i + batchSize);
            const numberedLines = batch.map(s => (subs.indexOf(s) + 1) + '|' + s.text).join('\n---\n');
            showStage('retry', Math.min(i + batchSize, missed.length), missed.length, i / missed.length);
            try {
                const res = await fetch('https://api.anthropic.com/v1/messages', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-api-key': anthropicKey,
                        'anthropic-version': '2023-06-01',
                        'anthropic-dangerous-direct-browser-access': 'true'
                    },
                    body: JSON.stringify({
                        model: 'claude-sonnet-4-6',
                        max_tokens: 4096,
                        system: [{
                            type: "text",
                            text: claudeSystemPrompt + nameGuide, // 이름 표는 names.js
                            cache_control: { type: "ephemeral" }
                        }],
                        messages: [{
                            role: 'user',
                            content: '다음 자막을 한국어로 번역해.\n규칙: 각 번호는 ---로 구분된 독립된 대사임. 번호 하나당 번역 결과도 정확히 하나. 절대 합치지 말 것. 번호|번역 형식으로만 응답.\n\n' + numberedLines
                        }]
                    })
                });
                const data = await res.json();
                data.content[0].text.split('\n').filter(l => l.match(/^\d+\|/)).forEach(line => {
                    const match = line.match(/^(\d+)\|(.+)/);
                    if (match) {
                        const idx = parseInt(match[1]) - 1;
                        if (idx >= 0 && idx < subs.length) subs[idx].kr = match[2].trim();
                    }
                });
            } catch (err) { }
        }
    }

    return subs;
}

let sttEngine = 'local'; // 'local' or 'openai'
let sttMode = 'simple';  // 'simple'(간편) or 'precise'(정밀)
try { sttMode = localStorage.getItem('sttMode') || sttMode; } catch (e) { }
let localWhisperUrl = 'http://127.0.0.1:8080/inference';
let openaiKey = '';
let anthropicKey = '';

// ── 커스텀 API 키 모달 로직 ──
const apiModal = createSettingsDialog('apiModal');
const openaiInput = document.getElementById('openaiInput');
const anthropicInput = document.getElementById('anthropicInput');
const localUrlInput = document.getElementById('localUrlInput');
const btnConfirmApi = document.getElementById('btnConfirmApi');
const keyBtn = document.getElementById('keyBtn');

// 선택한 엔진에 맞는 입력창만 보여주기
function showSttFields(engine) {
    document.getElementById('openaiGroup').hidden = engine !== 'openai';
    document.getElementById('localGroup').hidden = engine !== 'local';
}

// 라디오 버튼 이벤트 (UI 토글)
document.querySelectorAll('input[name="sttEngine"]').forEach(radio => {
    radio.addEventListener('change', (e) => {
        showSttFields(e.target.value);
    });
});

// 모달 열기 (기존 키가 있으면 인풋창에 채워줌)
function openApiModal() {
    openaiInput.value = openaiKey;
    anthropicInput.value = anthropicKey;
    localUrlInput.value = localWhisperUrl;
    document.querySelector(`input[name="sttEngine"][value="${sttEngine}"]`).checked = true;
    document.querySelector(`input[name="sttMode"][value="${sttMode}"]`).checked = true;
    
    // 모달 열 때 현재 설정된 엔진에 맞게 UI 표시
    showSttFields(sttEngine);
    
    showSettingsDialog(apiModal);
}

// 모달 닫기
function closeApiModal() {
    apiModal.close();
}

// 열쇠 버튼 누르면 모달 열림
keyBtn.addEventListener('click', openApiModal);

// 확인 버튼 누르면 변수에 키 저장 & 열쇠 아래 불빛 켜기
btnConfirmApi.addEventListener('click', () => {
    sttEngine = document.querySelector('input[name="sttEngine"]:checked').value;
    sttMode = document.querySelector('input[name="sttMode"]:checked').value;
    try { localStorage.setItem('sttMode', sttMode); } catch (e) { } // 다음에 열 때도 기억
    openaiKey = openaiInput.value.trim();
    anthropicKey = anthropicInput.value.trim();
    localWhisperUrl = localUrlInput.value.trim();
    
    const isSttReady = sttEngine === 'openai' ? openaiKey : localWhisperUrl;
    keyBtn.classList.toggle('is-on', Boolean(isSttReady || anthropicKey));
    
    closeApiModal();
    updateWaitingMessage();
});

let tracks = [];
let currentTrack = 0;
let mergedAudioUrl = null;

// ── 헤더 제목 ──
// setTitle  : 에피소드 제목. 칸보다 길면 옆으로 흐름
// setStatus : 진행 상황. 숫자를 읽어야 하므로 흐르지 않고, 밑줄이 진행 막대가 됨
const titleCell = document.getElementById('titleCell');
const titleLine = document.getElementById('titleLine');
const titleText = document.getElementById('titleText');
const titleSub = document.getElementById('titleSub');
const titleProgress = document.getElementById('titleProgress');
const ROLL_SPEED = 40; // 1초에 흐르는 거리(px)
let episodeTitle = '';

function setTitle(text) {
    episodeTitle = text;
    showTitle(text, '', 0);
}

function setStatus(text, ratio = 0) {
    showTitle(text, episodeTitle, ratio);
}

function showTitle(text, sub, ratio) {
    titleText.textContent = text;
    titleText.classList.remove('is-idle');
    titleSub.textContent = sub;
    titleCell.title = text;
    titleCell.classList.toggle('is-status', sub !== '');
    titleProgress.style.width = Math.min(1, ratio) * 100 + '%';
    rollTitle();
}

function rollTitle() {
    titleLine.querySelectorAll('.roll-copy').forEach(el => el.remove());
    titleLine.classList.remove('is-rolling');
    if (titleSub.textContent || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (titleText.scrollWidth <= titleText.clientWidth) return;

    // 제목 뒤에 네모와 같은 제목을 하나 더 붙여 끊기지 않고 이어지게 함
    titleLine.classList.add('is-rolling');
    const mark = document.createElement('span');
    mark.className = 'roll-mark roll-copy';
    const copy = document.createElement('span');
    copy.className = 'title-text roll-copy';
    copy.textContent = titleText.textContent;
    copy.setAttribute('aria-hidden', 'true');
    titleLine.append(mark, copy);
    const far = copy.offsetLeft - titleText.offsetLeft;
    titleLine.style.setProperty('--roll-far', -far + 'px');
    titleLine.style.setProperty('--roll-time', far / ROLL_SPEED / 0.9 + 's'); // 앞 10%는 멈춰 있는 시간
}

// 무엇을 불러왔는지 표시
function updateChecks() {
    document.getElementById('checkAudio').classList.toggle('is-loaded', audioLoaded);
    document.getElementById('checkSrt').classList.toggle('is-loaded', subtitles.length > 0);
}

async function mergeAudioFiles(files) {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const buffers = [];
    for (let i = 0; i < files.length; i++) {
        setStatus('Decoding Track ' + (i + 1) + '/' + files.length, i / files.length);
        await new Promise(r => setTimeout(r, 50));
        const arrayBuf = await files[i].arrayBuffer();
        const decoded = await audioCtx.decodeAudioData(arrayBuf);
        buffers.push(decoded);
    }
    setStatus('Merging ' + files.length + ' Tracks', 1);
    await new Promise(r => setTimeout(r, 50));
    const totalLength = buffers.reduce((sum, b) => sum + b.length, 0);
    const sampleRate = buffers[0].sampleRate;
    const channels = buffers[0].numberOfChannels;
    const merged = audioCtx.createBuffer(channels, totalLength, sampleRate);
    let offset = 0;
    for (const buf of buffers) {
        for (let ch = 0; ch < channels; ch++) {
            merged.getChannelData(ch).set(buf.getChannelData(ch), offset);
        }
        offset += buf.length;
    }
    audioCtx.close();
    setStatus('Converting', 1);
    await new Promise(r => setTimeout(r, 50));
    const wavBlob = bufferToWav(merged);
    return URL.createObjectURL(wavBlob);
}

// ── AudioBuffer를 WAV Blob으로 변환 ──
function bufferToWav(buffer) {
    const numCh = buffer.numberOfChannels;
    const sampleRate = buffer.sampleRate;
    const length = buffer.length * numCh * 2 + 44;
    const out = new ArrayBuffer(length);
    const view = new DataView(out);
    let pos = 0;
    function writeStr(s) { for (let i = 0; i < s.length; i++) view.setUint8(pos++, s.charCodeAt(i)); }
    function writeU32(v) { view.setUint32(pos, v, true); pos += 4; }
    function writeU16(v) { view.setUint16(pos, v, true); pos += 2; }
    writeStr('RIFF');
    writeU32(length - 8);
    writeStr('WAVE');
    writeStr('fmt ');
    writeU32(16);
    writeU16(1);
    writeU16(numCh);
    writeU32(sampleRate);
    writeU32(sampleRate * numCh * 2);
    writeU16(numCh * 2);
    writeU16(16);
    writeStr('data');
    writeU32(length - 44);
    for (let i = 0; i < buffer.length; i++) {
        for (let ch = 0; ch < numCh; ch++) {
            let sample = buffer.getChannelData(ch)[i];
            sample = Math.max(-1, Math.min(1, sample));
            view.setInt16(pos, sample < 0 ? sample * 0x8000 : sample * 0x7FFF, true);
            pos += 2;
        }
    }
    return new Blob([out], { type: 'audio/wav' });
}

window.addEventListener('resize', rollTitle);
document.fonts.ready.then(rollTitle);

let audioLoaded = false;

// 오디오를 불러오면 재생 버튼을 쓸 수 있게 함
function enablePlayer() {
    audioLoaded = true;
    [btnBack, btnPlay, btnFwd].forEach(btn => { btn.disabled = false; });
    updateChecks();
}

function fmt(s) {
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return m + ':' + (sec < 10 ? '0' : '') + sec;
}

function updateProgress() {
    if (!audio.duration) return;
    const pct = (audio.currentTime / audio.duration) * 100;
    progressFill.style.width = pct + '%';
    progressThumb.style.left = pct + '%';
    timeCurrent.textContent = fmt(audio.currentTime);
}

// ── 오디오 파일 로드 ──
audioInput.addEventListener('change', async e => {
    const files = Array.from(e.target.files);
    if (!files.length) return;

    if (subtitles.length > 0) {
        // 1. 초기화 여부 먼저 묻기
        const choice = await openDialog('newAudio');
        if (choice === null) { // 창을 닫으면 오디오 불러오기 취소
            e.target.value = '';
            return;
        }

        if (choice === 'reset') {
            // 2. 초기화한다고 했는데, 아직 저장을 안 했다면 경고창 띄우기!
            if (isUnsaved) {
                const action = await askToSaveSubtitles();
                if (action === 'cancel') {
                    e.target.value = ''; // 오디오 불러오기 취소
                    return; 
                }
            }
            
            // 승인 후 깔끔하게 비우기
            subtitles = []; 
            document.querySelector('.subtitle-area').innerHTML = ''; 
            updateWaitingMessage(); 
        }
    }

    files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    tracks = files;
    const name = files.length > 1
        ? files[0].name.replace(/\.[^.]+$/, '') + ' (' + files.length + ' Tracks)'
        : files[0].name.replace(/\.[^.]+$/, '');
    setTitle(name);
    const cover = document.getElementById('coverImg');
    const outer = document.querySelector('.outer'); // 전체 배경 요소

    jsmediatags.read(files[0], {
        onSuccess: tag => {
            const pic = tag.tags.picture;
            if (pic) {
                const bytes = new Uint8Array(pic.data);
                const blob = new Blob([bytes], { type: pic.format });
                const imgUrl = URL.createObjectURL(blob);
                cover.style.backgroundImage = 'url(' + imgUrl + ')';
                cover.style.backgroundSize = 'cover';
                cover.style.backgroundPosition = 'center';
                cover.textContent = '';

                // 이미지 로드 후 평균 색상 추출하여 배경색으로 사용
                const img = new Image();
                img.src = imgUrl;
                img.onload = () => {
                    const canvas = document.createElement('canvas');
                    const ctx = canvas.getContext('2d');
                    canvas.width = img.width;
                    canvas.height = img.height;
                    ctx.drawImage(img, 0, 0);
                    
                    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                    let r = 0, g = 0, b = 0;
                    
                    // 픽셀 띄엄띄엄(성능 최적화) 검사하여 색상 합산
                    for (let i = 0; i < data.length; i += 40) { 
                        r += data[i];
                        g += data[i+1];
                        b += data[i+2];
                    }
                    const count = data.length / 40;
                    r = Math.floor(r / count);
                    g = Math.floor(g / count);
                    b = Math.floor(b / count);

                    // 🚀 추가: 채도 부스팅 (Saturation Boosting)
                    const saturationFactor = 1.2; // 여기서 채도 강도를 조절하세요! (1.0 = 원본)
                    const gray = (r * 299 + g * 587 + b * 114) / 1000; // 현재 색상의 흑백(밝기) 기준점 구하기
                    
                    // 회색(무채색)을 기준으로 색상값을 바깥으로 밀어내어 채도를 증폭시킵니다.
                    r = Math.min(255, Math.max(0, Math.floor(gray + saturationFactor * (r - gray))));
                    g = Math.min(255, Math.max(0, Math.floor(gray + saturationFactor * (g - gray))));
                    b = Math.min(255, Math.max(0, Math.floor(gray + saturationFactor * (b - gray))));
                    
                    // 추출한 평균 색상으로 부드럽게 배경색 변경
                    outer.style.transition = 'background-color 0.8s ease';
                    outer.style.backgroundColor = `rgb(${r}, ${g}, ${b})`;

                    // 인간의 눈에 보이는 밝기(휘도) 계산 (0~255)
                    const brightness = (r * 299 + g * 587 + b * 114) / 1000;
                    
                    // 밝기가 128보다 낮으면(어두우면) dark-bg 클래스 추가
                    if (brightness < 128) {
                        outer.classList.add('dark-bg');
                    } else {
                        outer.classList.remove('dark-bg');
                    }
                };
            } else {
                // 표지가 없을 경우 기본 파란색(--blue)으로 원복
                cover.style.backgroundImage = 'none';
                cover.textContent = '?';
                outer.style.backgroundColor = 'var(--blue)';
                outer.classList.remove('dark-bg');
            }
            // 파일이 하나면 파일 이름 대신 태그의 제목을 씀
            if (tag.tags.title && files.length === 1) setTitle(tag.tags.title);
        },
        onError: () => {
            cover.style.backgroundImage = 'none';
            cover.textContent = '?';
            outer.style.backgroundColor = 'var(--blue)';
            outer.classList.remove('dark-bg');
        }
    });
    if (files.length > 1) {
        mergedAudioUrl = await mergeAudioFiles(files);
        audio.src = mergedAudioUrl;
        enablePlayer();
        updateWaitingMessage();
        setTitle(name);
    } else {
        audio.src = URL.createObjectURL(files[0]);
        enablePlayer();
        updateWaitingMessage();
    }
});

// ── 저장 경고 커스텀 모달 (Promise) ──
async function askToSaveSubtitles() {
    // 저장할 게 없으면 패스!
    if (!isUnsaved || subtitles.length === 0) return 'proceed';

    const choice = await openDialog('unsaved');
    if (choice === 'discard') {
        isUnsaved = false; // 폐기 완료
        return 'proceed';
    }
    if (choice === 'save') {
        // 파일 이름 창에서 취소하면 작업도 멈춤
        return (await exportSubtitles()) ? 'proceed' : 'cancel';
    }
    return 'cancel';
}

audio.addEventListener('loadedmetadata', () => {
    timeTotal.textContent = fmt(audio.duration);
    updateProgress(); // 진행바를 처음으로
});

audio.addEventListener('timeupdate', updateProgress);

// 재생 버튼 모양은 오디오의 실제 상태를 따라감
const playSvg = '<svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 1.5v15l14-7.5z"/></svg>';
const pauseSvg = '<svg width="14" height="16" viewBox="0 0 14 16" fill="currentColor" aria-hidden="true"><path d="M1 0h4v16H1zM9 0h4v16H9z"/></svg>';
function updatePlayKey() {
    const playing = !audio.paused && !audio.ended;
    btnPlay.classList.toggle('is-on', playing);
    btnPlay.setAttribute('aria-label', playing ? '일시정지' : '재생');
    playIcon.innerHTML = playing ? pauseSvg : playSvg;
}
['play', 'pause', 'ended', 'emptied'].forEach(type => audio.addEventListener(type, updatePlayKey));
updatePlayKey();

btnPlay.addEventListener('click', () => {
    if (!audioLoaded) return;
    if (audio.paused) audio.play().catch(updatePlayKey);
    else audio.pause();
});

btnBack.addEventListener('click', () => {
    if (!audioLoaded) return;
    audio.currentTime = Math.max(0, audio.currentTime - 10);
});

btnFwd.addEventListener('click', () => {
    if (!audioLoaded) return;
    audio.currentTime = Math.min(audio.duration, audio.currentTime + 10);
});

// 진행바: 누른 곳으로 이동하고, 누른 채 끌 수도 있음
let dragging = false;
function seekTo(e) {
    if (!audio.duration) return;
    const rect = progressBar.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    audio.currentTime = pct * audio.duration;
    updateProgress();
}
progressBar.addEventListener('mousedown', e => {
    if (!audioLoaded || e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    seekTo(e);
});
window.addEventListener('mousemove', e => { if (dragging) seekTo(e); });
window.addEventListener('mouseup', () => { dragging = false; });

// ── 사이드바 설정 ──
function setKey(btn, on) {
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-pressed', on);
}

function applySubtitleMode() {
    const mode = document.querySelector('.key[data-group="subtitle"].is-on').dataset.value;
    document.querySelectorAll('.subtitle-kr').forEach(el => {
        el.style.display = (mode === 'en') ? 'none' : 'block';
    });
    document.querySelectorAll('.subtitle-en').forEach(el => {
        el.style.display = (mode === 'kr') ? 'none' : 'block';
    });
}

// 자막 표시, 재생 속도: 하나를 누르면 나머지가 올라옴
document.querySelectorAll('.key[data-group]').forEach(btn => {
    btn.addEventListener('click', () => {
        const group = btn.dataset.group;
        document.querySelectorAll(`.key[data-group="${group}"]`).forEach(k => setKey(k, k === btn));
        if (group === 'subtitle') applySubtitleMode();
        if (group === 'speed') {
            // defaultPlaybackRate도 바꿔야 새 오디오를 불러와도 속도가 유지됨
            audio.defaultPlaybackRate = audio.playbackRate = parseFloat(btn.dataset.value);
        }
    });
});

// 스포일러 방지: 누를 때마다 켜고 끔
const spoilerBtn = document.getElementById('spoilerBtn');
spoilerBtn.addEventListener('click', () => {
    const on = !spoilerBtn.classList.contains('is-on');
    setKey(spoilerBtn, on);
    document.querySelector('.subtitle-area').classList.toggle('spoiler-on', on);
});

// 마우스로 누른 버튼에는 포커스를 남기지 않음 (스페이스바가 항상 재생으로 동작하도록)
document.querySelectorAll('.outer .key, .outer .dip').forEach(btn => btn.addEventListener('mousedown', e => e.preventDefault()));

// ── SRT 파서 ──
function parseSRT(text) {
    const blocks = text.trim().replace(/\r\n/g, '\n').split('\n\n');
    return blocks.map(block => {
        const lines = block.split('\n');
        if (lines.length < 3) return null;
        const times = lines[1].split(' --> ');
        const textLines = lines.slice(2);
        if (textLines.length >= 2) {
            return {
                start: srtTimeToSec(times[0]),
                end: srtTimeToSec(times[1]),
                text: textLines[0],
                kr: textLines[1]
            };
        } else {
            return {
                start: srtTimeToSec(times[0]),
                end: srtTimeToSec(times[1]),
                text: textLines[0]
            };
        }
    }).filter(Boolean);
}

function srtTimeToSec(str) {
    const [h, m, rest] = str.trim().split(':');
    const [s, ms] = rest.split(',');
    return parseInt(h) * 3600 + parseInt(m) * 60 + parseInt(s) + parseInt(ms) / 1000;
}

// ── 자막 렌더링 ──
let subtitles = [];

function renderSubtitles(subs) {
    subtitles = subs;
    updateChecks();
    const area = document.querySelector('.subtitle-area');
    area.innerHTML = '';
    area.style.justifyContent = '';
    const topSpacer = document.createElement('div');
    topSpacer.style.minHeight = '50%';
    area.appendChild(topSpacer);

    subs.forEach((sub, i) => {
        const line = document.createElement('div');
        line.className = 'subtitle-line';
        line.dataset.index = i;

        const en = document.createElement('div');
        en.className = 'subtitle-en';
        en.textContent = sub.text;

        const kr = document.createElement('div');
        kr.className = 'subtitle-kr';
        kr.textContent = sub.kr || '';

        line.appendChild(kr);
        line.appendChild(en);

        // 클릭하면 해당 시간으로 이동
        line.addEventListener('click', () => {
            if (audioLoaded) {
                audio.currentTime = sub.start;
            }
        });

        area.appendChild(line);
    });

    const bottomSpacer = document.createElement('div');
    bottomSpacer.style.minHeight = '50%';
    area.appendChild(bottomSpacer);

    // 현재 자막 표시 설정 적용
    applySubtitleMode();

    // 첫 번째 줄을 중앙으로
    const firstLine = area.querySelector('.subtitle-line');
    if (firstLine) {
        firstLine.classList.add('active');
        const offset = firstLine.offsetTop - (area.clientHeight / 2) + (firstLine.clientHeight / 2);
        area.scrollTo({ top: offset });
    }
}

// ── 타임싱크 ──
let lastActiveIndex = -1;
let lastRevealedIndex = -1; // 💡 스포일러가 해제된 최신 위치를 기억할 변수 추가!

function syncSubtitles() {
    if (!subtitles.length) return;
    const t = audio.currentTime;
    let activeIndex = -1;
    let revealedIndex = -1;

    // 1. 현재 타이밍 계산
    for (let i = 0; i < subtitles.length; i++) {
        // 현재 시간(t)이 자막 시작 시간보다 뒤에 있다면 일단 '밝혀진(revealed)' 상태로 갱신
        if (t >= subtitles[i].start) {
            revealedIndex = i;
        }
        // 정확히 말하고 있는 시간대라면 '활성화(active)' 상태로 지정
        if (t >= subtitles[i].start && t < subtitles[i].end) {
            activeIndex = i;
        }
    }

    const area = document.querySelector('.subtitle-area');

    // 2. 스포일러(밝혀짐) 상태 업데이트 (바뀌었을 때만 실행해서 성능 최적화)
    if (revealedIndex !== lastRevealedIndex) {
        lastRevealedIndex = revealedIndex;
        area.querySelectorAll('.subtitle-line').forEach((el, idx) => {
            if (idx <= revealedIndex) {
                el.classList.add('revealed'); // 지나온 대사들은 revealed 클래스 추가
            } else {
                el.classList.remove('revealed');
            }
        });
    }

    // 3. 현재 재생 중인 대사 하이라이트 및 스크롤 (기존 로직과 동일)
    if (activeIndex !== lastActiveIndex) {
        lastActiveIndex = activeIndex;
        area.querySelectorAll('.subtitle-line').forEach(el => el.classList.remove('active'));

        if (activeIndex >= 0) {
            const activeLine = area.querySelector(`.subtitle-line[data-index="${activeIndex}"]`);
            if (activeLine) {
                activeLine.classList.add('active');
                const areaRect = area.getBoundingClientRect();
                const lineRect = activeLine.getBoundingClientRect();
                const offset = lineRect.top - areaRect.top + area.scrollTop - (area.clientHeight / 2) + (activeLine.clientHeight / 2);
                area.scrollTo({ top: offset, behavior: 'smooth' });
            }
        }
    }
}

function syncLoop() {
    syncSubtitles();
    requestAnimationFrame(syncLoop);
}
requestAnimationFrame(syncLoop);

// ── SRT 내보내기 ──
async function exportSubtitles() {
    if (!subtitles.length) return false;
    let srt = '';
    subtitles.forEach((sub, i) => {
        srt += (i + 1) + '\n';
        srt += secToSrtTime(sub.start) + ' --> ' + secToSrtTime(sub.end) + '\n';
        srt += sub.text + '\n';
        if (sub.kr) srt += sub.kr + '\n';
        srt += '\n';
    });
    const blob = new Blob([srt], { type: 'text/plain' });
    const defaultName = 'subtitles_' + Date.now();
    const fileName = await openDialog('fileName', { name: defaultName, ext: '.srt' });
    
    // 취소 누르면 저장 실패로 간주
    if (fileName === null) return false; 

    const link = document.createElement('a');
    link.download = (fileName || defaultName) + '.srt';
    link.href = URL.createObjectURL(blob);
    link.click();
    
    // 저장이 성공적으로 끝나면 저장 상태를 false로 변경
    isUnsaved = false; 
    return true;
}

// 좌측 메뉴 SRT 내보내기 버튼 이벤트
document.getElementById('exportSrtBtn').addEventListener('click', exportSubtitles);

function secToSrtTime(sec) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    const ms = Math.round((sec % 1) * 1000);
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0') + ',' + String(ms).padStart(3, '0');
}

// ── SRT 파일 로드 ──
document.getElementById('srtInput').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;

    if (subtitles.length > 0) {
        // 생성해 둔 미저장 자막이 있다면 경고 모달 띄우기
        if (isUnsaved) {
            const action = await askToSaveSubtitles();
            if (action === 'cancel') {
                e.target.value = '';
                return;
            }
        } else {
            // 외부에서 불러온 자막은 일반 confirm 사용
            const replace = await openDialog('replaceSrt');
            if (!replace) {
                e.target.value = '';
                return;
            }
        }
    }

    const reader = new FileReader();
    reader.onload = ev => {
        const subs = parseSRT(ev.target.result);
        renderSubtitles(subs);
        isUnsaved = false; // 외부에서 로드한 파일은 이미 저장된 상태로 간주
    };
    reader.readAsText(file);
    e.target.value = '';
});

// ── 수동 자막 생성 로직  ──
async function runSubtitleGeneration() {
    // 1. 방어 로직 : 오디오 파일이 없거나 키가 없으면 튕겨냄
    if (!audioLoaded || !tracks.length) {
        openDialog('needAudio');
        return;
    }
    const isSttReady = sttEngine === 'openai' ? openaiKey : localWhisperUrl;
    if (!isSttReady || !anthropicKey) {
        if (await openDialog('needKey')) openApiModal();
        return;
    }


    // 2. 이미 자막이 있을 경우 경고
    let runSTT = true;
    if (subtitles.length) {
        runSTT = await openDialog('regenerate');
    }

    // 3. 실행 승인 시 본격적인 STT + 번역 시작
    if (runSTT) {
        // 대기 화면 UI 변경
        const area = document.querySelector('.subtitle-area');
        area.style.justifyContent = 'center';
        area.innerHTML = `
            <div class="subtitle-line active" style="text-align: center; opacity: 0.7; background: var(--light-blue);">
                <div class="subtitle-kr">자막 물질화 대기 중...<br>타임 볼텍스를 통과하며 번역 중입니다.</div>
                <div class="subtitle-en">Waiting for subtitle materialization...<br>Translation in progress.</div>
            </div>
        `;
        
        try {
            const subs = await transcribeAll(tracks);
            showStage('names', 1, 1, 1);
            await unifyNames(subs); // 이름 철자와 한국어 표기 통일 (names.js)
            const translated = await translateSubtitles(subs);
            renderSubtitles(translated);

            isUnsaved = true; // 새로 생성된 자막은 아직 저장되지 않은 상태로 간주
            
            // 번역이 끝나면 타이틀바 원래 이름으로 복구
            setTitle(episodeTitle);
        } catch (error) {
            console.error('번역 중 에러 발생:', error);
            
            // 🚨 [추가된 부분] 용량 초과 에러가 '아닐 때만' 기존 API 경고창 띄우기!
            if (error.message !== "FILE_TOO_LARGE") {
                if (await openDialog('generateFailed')) openApiModal();
            }

            // 에러가 났을 때 안내 문구 원상복구
            subtitles = []; 
            updateWaitingMessage(); 

            // 🚨 타이틀바도 원래 오디오 이름으로 복구!
            setTitle(episodeTitle);
        }
    }
}

// ── 안내 문구(대기 화면) 동적 업데이트 ──
function updateWaitingMessage() {
    updateChecks();
    // 이미 자막이 생성되어 화면에 뿌려진 상태라면 작동하지 않음
    if (subtitles.length > 0) return;

    const area = document.querySelector('.subtitle-area');
    area.style.justifyContent = 'center';

    let krText = "자막 물질화 대기 중";
    let enText = "Waiting for subtitle materialization...";
    let btnHtml = "";

    const isSttReady = sttEngine === 'openai' ? openaiKey : localWhisperUrl;

    // 조건에 따라 텍스트와 버튼 렌더링 변경
    if (audioLoaded && isSttReady && anthropicKey) {
        krText = "자막 물질화 준비 완료! \n자막 생성 시작하기 버튼을 누르거나 \nSRT 파일을 불러오세요.";
        enText = "Translation circuits connected and ready.";
        // 🌟 오디오와 키가 모두 세팅되었을 때만 예쁜 생성 버튼 등장!
        btnHtml = `<button id="inlineGenerateBtn" class="inline-generate-btn key key--text key--primary">
             <img src="icons/generate.svg" class="btn-svg-icon" alt=""> 자막 생성 시작하기
           </button>`;
    } else if (audioLoaded && (!isSttReady || !anthropicKey)) {
        krText = "오디오 스캔 완료. SRT 파일을 불러오거나, \n우측 상단의 열쇠 아이콘을 눌러 API 키를 입력하세요.";
        enText = "Audio scanned.";
    } else if (!audioLoaded && (isSttReady && anthropicKey)) {
        krText = "API 키 인식 완료. \nAUDIO 폴더를 눌러 오디오를 불러오세요.";
        enText = "Keys verified.";
    } else {
        krText = "자막 물질화 대기 중";
        enText = "Waiting for subtitle materialization...";
    }

    // HTML 화면에 쏴주기
    area.innerHTML = `
    <div class="subtitle-line active" style="text-align: center; background: transparent;">
        <div class="subtitle-kr" style="color: var(--warm-gray);">${krText}</div>
        <div class="subtitle-en" style="color: var(--border);">${enText}</div>
        ${btnHtml ? `<div style="margin-top: 10px;">${btnHtml}</div>` : ''}
    </div>
    `;

    // 🌟 렌더링 된 버튼에 클릭 이벤트 달아주기
    const inlineBtn = document.getElementById('inlineGenerateBtn');
    if (inlineBtn) {
        inlineBtn.addEventListener('click', runSubtitleGeneration);
    }
}

// ── 페이지 첫 로드 시 대기 화면 한 번 그려주기 ──
updateWaitingMessage();

// ── 프롬프트 모달 로직 ──
const promptModal = createSettingsDialog('promptModal');
const whisperTextarea = document.getElementById('whisperTextarea');
const defaultWhisperPrompt = whisperPrompt;

const defaultPrompt = claudeSystemPrompt;
const promptTextarea = document.getElementById('promptTextarea');

// 페이지 로드 시 복원
const savedWhisperPrompt = localStorage.getItem('whisperPrompt');
if (savedWhisperPrompt) whisperPrompt = savedWhisperPrompt;

const savedClaudePrompt = localStorage.getItem('claudePrompt');
if (savedClaudePrompt) claudeSystemPrompt = savedClaudePrompt;

// 열기
document.getElementById('promptBtn').addEventListener('click', () => {
    promptTextarea.value = claudeSystemPrompt;
    whisperTextarea.value = localStorage.getItem('whisperDisplay') || defaultWhisperDisplay;  // ← 이 줄
    showSettingsDialog(promptModal);
});

// 확인
document.getElementById('btnConfirmPrompt').addEventListener('click', () => {
    claudeSystemPrompt = promptTextarea.value.trim();
    const displayText = whisperTextarea.value.trim();
    whisperPrompt = displayToPrompt(displayText);
    localStorage.setItem('claudePrompt', claudeSystemPrompt);
    localStorage.setItem('whisperPrompt', whisperPrompt);
    localStorage.setItem('whisperDisplay', displayText);
    promptModal.close();
});
// 초기화
document.getElementById('btnResetPrompt').addEventListener('click', async () => {
    if (await openDialog('resetPrompt')) {
        promptTextarea.value = defaultPrompt;
        whisperTextarea.value = defaultWhisperDisplay;
    }
});

// ── 눈동자 아이콘 (SVG) 세팅 ──
const eyeOpenSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`;
const eyeClosedSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>`;

// ── 눈동자 아이콘 클릭 시 비밀번호 보이기/숨기기 ──
document.querySelectorAll('.eye-btn').forEach(btn => {
    // 1. 처음 화면이 켜질 때 기본 눈동자(SVG) 렌더링
    btn.innerHTML = eyeOpenSvg;

    // 2. 클릭 이벤트
    btn.addEventListener('click', function() {
        const input = this.previousElementSibling; 
        
        if (input.type === 'password') {
            input.type = 'text';
            this.innerHTML = eyeClosedSvg; // 눈 감은 SVG로 교체
        } else {
            input.type = 'password';
            this.innerHTML = eyeOpenSvg;   // 눈 뜬 SVG로 교체
        }
    });
});

// ── 키보드 단축키 지원 ──
window.addEventListener('keydown', (e) => {
    // 1. 예외 처리: 입력창(input, textarea)에 포커스가 있을 때는 단축키 작동 방지
    const targetTag = e.target.tagName.toLowerCase();
    if (targetTag === 'input' || targetTag === 'textarea' || e.target.isContentEditable) {
        return;
    }

    // 키보드(Tab)로 고른 버튼은 스페이스바로 그 버튼을 누름
    if (targetTag === 'button' && e.code === 'Space' && e.target.matches(':focus-visible')) return;

    // 2. 예외 처리: 오디오가 아직 로드되지 않았다면 무시
    if (!audioLoaded) return;

    // 다이얼로그가 열려 있을 때는 플레이어가 반응하지 않도록 함
    if (document.querySelector('dialog[open]')) return;

    // 3. 키보드 입력에 따른 동작 매핑
    switch (e.code) {
        case 'Space':
            e.preventDefault(); // 스페이스바 누를 때 화면이 아래로 스크롤되는 기본 동작 방지
            btnPlay.click();    // 마우스로 플레이 버튼을 누른 것과 똑같이 동작시킴
            break;
            
        case 'ArrowLeft':
            e.preventDefault(); // 방향키 스크롤 방지
            btnBack.click();    // -10초 버튼 클릭
            break;
            
        case 'ArrowRight':
            e.preventDefault(); // 방향키 스크롤 방지
            btnFwd.click();     // +10초 버튼 클릭
            break;
    }
});