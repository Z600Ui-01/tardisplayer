// ══════════════════════════════════════
// 다이얼로그 컴포넌트
// 문구를 고치려면 아래 DIALOGS만 수정하면 됩니다.
//
// 사용법:  const answer = await openDialog('newAudio');
//          닫기(X)나 Esc를 누르면 null이 돌아옵니다.
//
// 닫기는 오른쪽 위 X가 맡습니다. 취소·닫기·확인처럼 닫기만 하는 버튼은 넣지 마세요.
// 할 일이 없는 안내 창은 actions를 비워 두면 버튼 없이 나옵니다.
//
// kind : 'primary' 검정 / 'danger' 빨강 / 'danger-line' 빨강 글자 / 없으면 기본
// side : true면 왼쪽 끝에 따로 배치
// ══════════════════════════════════════
const DIALOGS = {
    // ── 확인 ──
    newAudio: {
        title: 'New Audio',
        lead: '기존 자막을 초기화할까요?',
        desc: '새로운 오디오를 불러옵니다. 유지하면 지금 자막을 새 오디오에 그대로 사용합니다.',
        actions: [
            { label: '유지하기', value: 'keep', focus: true },
            { label: '초기화하기', value: 'reset', kind: 'danger' }
        ]
    },
    unsaved: {
        title: 'Unsaved Subtitles',
        size: 'md',
        lead: '자막이 아직 저장되지 않았습니다.',
        desc: '저장하지 않고 계속하면 생성한 자막이 삭제됩니다.',
        actions: [
            { label: '저장 없이 삭제', value: 'discard', kind: 'danger-line', side: true },
            { label: '저장하기', value: 'save', kind: 'primary', focus: true }
        ]
    },
    replaceSrt: {
        title: 'Replace Subtitles',
        lead: '새 파일로 교체할까요?',
        desc: '지금 화면에 있는 자막이 새 SRT 파일의 자막으로 바뀝니다.',
        actions: [
            { label: '교체하기', value: 'ok', kind: 'primary', focus: true }
        ]
    },
    regenerate: {
        title: 'Regenerate',
        lead: '자막을 새로 생성할까요?',
        desc: '기존 자막은 삭제되고 API 토큰이 사용됩니다.',
        actions: [
            { label: '새로 생성하기', value: 'ok', kind: 'danger' }
        ]
    },
    resetPrompt: {
        title: 'Reset Prompt',
        lead: '프롬프트를 처음 상태로 되돌릴까요?',
        desc: '직접 수정한 내용이 기본값으로 바뀝니다.',
        actions: [
            { label: '되돌리기', value: 'ok', kind: 'danger' }
        ]
    },

    // ── 입력 ──
    fileName: ({ name, ext }) => ({
        title: 'Save As',
        input: { label: '파일 이름', value: name, suffix: ext },
        actions: [
            { label: '저장하기', value: 'ok', kind: 'primary' }
        ]
    }),

    // ── 안내 ──
    needAudio: {
        title: 'No Audio',
        lead: '오디오를 먼저 불러와 주세요.',
        desc: '왼쪽의 AUDIO 폴더를 눌러 파일을 선택할 수 있습니다.'
    },
    needKey: {
        title: 'No API Key',
        lead: 'API 키를 먼저 입력해 주세요.',
        desc: '자막을 생성하려면 음성 인식과 번역에 쓸 키가 필요합니다. 음성 인식은 로컬 서버로도 할 수 있습니다.',
        actions: [
            { label: '입력하러 가기', value: 'ok', kind: 'primary', focus: true }
        ]
    },
    tooLarge: ({ files }) => ({
        title: 'TARDIS Overload',
        size: 'md',
        lead: '파일이 너무 커서 타디스에 과부하가 걸렸습니다.',
        desc: 'OpenAI는 파일당 25MB까지 받을 수 있습니다. 아래 파일을 20MB 이하로 나눠 다시 불러와 주세요.',
        list: files
    }),
    generateFailed: {
        title: 'Generation Failed',
        lead: '자막을 생성하지 못했습니다.',
        desc: '아래 내용을 확인한 뒤 다시 시도해 주세요.',
        list: ['로컬 서버가 켜져 있고 주소가 맞는지', 'API 키가 정확하고 만료되지 않았는지', '오디오 파일에 음성이 들어 있는지'],
        actions: [
            { label: '설정 확인하기', value: 'ok', kind: 'primary', focus: true }
        ]
    },
    captureFailed: {
        title: 'Capture Failed',
        lead: '화면을 캡처하지 못했습니다.',
        desc: '다시 시도하거나 다른 브라우저에서 열어 주세요.'
    }
};

// ── 설정 창: 입력 항목이 많아 내용만 따로 작성 ──
const SETTINGS_DIALOGS = {
    apiModal: {
        title: 'API Settings',
        size: 'md',
        html: `
            <fieldset class="field">
                <legend class="field-label" style="margin-bottom:8px">음성 인식(STT) 엔진</legend>
                <div class="key-row">
                    <label class="key"><input type="radio" name="sttEngine" value="local" checked><span class="key-face"><span>로컬 서버</span><span class="light"></span></span></label>
                    <label class="key"><input type="radio" name="sttEngine" value="openai"><span class="key-face"><span>OpenAI API</span><span class="light"></span></span></label>
                </div>
            </fieldset>
            <div class="field" id="openaiGroup" hidden>
                <label class="field-label" for="openaiInput">OpenAI API 키</label>
                <div class="input-box">
                    <input type="password" id="openaiInput" placeholder="sk-..." autocomplete="off">
                    <button type="button" class="eye-btn dip" aria-label="키 보기"></button>
                </div>
                <p class="field-help">음성 인식에 사용합니다. OpenAI가 이 기능을 종료해 2027년 2월 26일부터 쓸 수 없습니다. <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener">OpenAI에서 키 발급받기</a></p>
            </div>
            <div class="field" id="localGroup">
                <label class="field-label" for="localUrlInput">로컬 Whisper 서버 주소</label>
                <div class="input-box">
                    <input type="text" id="localUrlInput" placeholder="http://127.0.0.1:8080/inference">
                </div>
                <p class="field-help">내 컴퓨터에서 켜 둔 whisper.cpp의 주소입니다. large-v3-turbo 모델을 권장합니다.</p>
            </div>
            <fieldset class="field">
                <legend class="field-label" style="margin-bottom:8px">자막 생성 방식</legend>
                <div class="key-row">
                    <label class="key"><input type="radio" name="sttMode" value="simple" checked><span class="key-face"><span>간편</span><span class="light"></span></span></label>
                    <label class="key"><input type="radio" name="sttMode" value="precise"><span class="key-face"><span>정밀</span><span class="light"></span></span></label>
                </div>
                <p class="field-help">간편: 약 15분. 빠르게 한 번 듣습니다.<br>정밀: 약 1시간. 놓친 대사를 다시 찾습니다.<br>2시간 분량 기준이며, 컴퓨터에 따라 달라집니다.</p>
            </fieldset>
            <div class="field">
                <label class="field-label" for="anthropicInput">Anthropic API 키</label>
                <div class="input-box">
                    <input type="password" id="anthropicInput" placeholder="sk-ant-..." autocomplete="off">
                    <button type="button" class="eye-btn dip" aria-label="키 보기"></button>
                </div>
                <p class="field-help">Claude 번역에 사용합니다. <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">Anthropic에서 키 발급받기</a></p>
            </div>`,
        actions: [
            { label: '저장하기', id: 'btnConfirmApi', kind: 'primary' }
        ]
    },
    promptModal: {
        title: 'Prompt Settings',
        size: 'lg',
        html: `
            <div class="field">
                <label class="field-label" for="whisperTextarea">음성 인식(STT) 고유명사 힌트</label>
                <div class="input-box"><textarea id="whisperTextarea" rows="4"></textarea></div>
                <p class="field-help">캐릭터나 행성 이름을 쉼표로 구분해 입력하세요. 자막의 이름도 여기 적은 철자로 통일합니다.</p>
            </div>
            <div class="field">
                <label class="field-label" for="promptTextarea">번역 시스템 프롬프트</label>
                <div class="input-box"><textarea id="promptTextarea" rows="12"></textarea></div>
                <p class="field-help">Claude가 번역할 때 따르는 지침입니다. 캐릭터 말투와 관계 설정을 자유롭게 수정하세요.</p>
            </div>`,
        actions: [
            { label: '초기화', id: 'btnResetPrompt', side: true },
            { label: '저장하기', id: 'btnConfirmPrompt', kind: 'primary' }
        ]
    }
};

// 창 왼쪽 위의 장식 (index.html의 메인 창과 같은 그림)
const WINDOW_DOTS = '<svg class="window-dots" width="50" height="14" viewBox="0 0 50 14" fill="currentColor" aria-hidden="true"><rect x="1.5" y="1.5" width="47" height="11" rx="5.5" fill="none" stroke="currentColor"/><circle cx="9" cy="7" r="2"/><circle cx="25" cy="7" r="2"/><circle cx="41" cy="7" r="2"/></svg>';

// ── 창 만들기 (모든 다이얼로그가 이 함수 하나로 만들어짐) ──
function buildDialog(spec, onAnswer) {
    const make = (tag, className, text) => {
        const el = document.createElement(tag);
        if (className) el.className = className;
        if (text !== undefined) el.textContent = text; // 파일 이름 등은 항상 글자로만 넣기
        return el;
    };

    const dialog = make('dialog', 'dialog dialog--' + (spec.size || 'sm'));
    dialog.setAttribute('aria-label', spec.title);

    // 타이틀바
    const bar = make('div', 'dialog-bar');
    const close = make('button', 'dialog-close dip');
    close.type = 'button';
    close.setAttribute('aria-label', '닫기');
    close.innerHTML = '<svg width="12" height="12" viewBox="0 0 12 12" stroke="currentColor" stroke-width="2"><path d="M1 1l10 10M11 1L1 11"/></svg>';
    close.addEventListener('click', () => onAnswer(null));
    bar.innerHTML = WINDOW_DOTS;
    bar.append(make('h2', 'dialog-title', spec.title), close);

    // 본문
    const body = make('div', 'dialog-body');
    let input = null;
    if (spec.html) body.innerHTML = spec.html;
    if (spec.lead) {
        const message = make('div', 'dialog-message');
        message.append(make('p', 'dialog-lead', spec.lead));
        if (spec.desc) message.append(make('p', 'dialog-desc', spec.desc));
        body.append(message);
    }
    if (spec.list) {
        const list = make('ul', 'dialog-list');
        spec.list.forEach(text => list.append(make('li', '', text)));
        body.append(list);
    }
    if (spec.input) {
        const field = make('label', 'field');
        const box = make('div', 'input-box');
        input = make('input');
        input.type = 'text';
        input.value = spec.input.value;
        input.addEventListener('keydown', e => {
            if (e.key === 'Enter' && !e.isComposing) { // 한글 조합 중 Enter는 무시
                e.preventDefault();
                onAnswer(input.value);
            }
        });
        box.append(input, make('span', 'input-suffix', spec.input.suffix));
        field.append(make('span', 'field-label', spec.input.label), box);
        body.append(field);
    }

    // 버튼
    const actions = make('div', 'dialog-actions');
    (spec.actions || []).forEach(action => {
        const btn = make('button', 'key key--text' + (action.kind ? ' key--' + action.kind : '') + (action.side ? ' is-side' : ''), action.label);
        btn.type = 'button';
        if (action.id) btn.id = action.id;
        else btn.addEventListener('click', () => onAnswer(input ? input.value : action.value));
        if (action.focus) btn.autofocus = true;
        actions.append(btn);
    });

    dialog.append(bar, body);
    if (spec.actions) dialog.append(actions);
    dialog.tabIndex = -1;
    return dialog;
}

// ── 안내·확인·입력 창 띄우기 ──
function openDialog(name, data) {
    const spec = typeof DIALOGS[name] === 'function' ? DIALOGS[name](data) : DIALOGS[name];
    return new Promise(resolve => {
        let answer = null;
        const dialog = buildDialog(spec, value => { answer = value; dialog.close(); });
        dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); });
        document.body.append(dialog);
        dialog.showModal();
        const input = dialog.querySelector('input');
        if (input) {
            input.focus();
            input.select();
        } else if (!dialog.querySelector('[autofocus]')) {
            dialog.focus(); // 삭제 버튼이 Enter로 바로 눌리지 않도록 함
        }
        // 안내 창은 Enter로도 닫기
        if (!spec.actions) dialog.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === dialog) dialog.close(); });
    });
}

// ── 설정 창 만들어 두기 (페이지에 계속 남아 있음) ──
function createSettingsDialog(id) {
    const dialog = buildDialog(SETTINGS_DIALOGS[id], () => dialog.close());
    dialog.id = id;
    // 바깥을 누르면 닫기. 글자를 드래그하다 바깥에서 손을 떼는 경우는 제외
    dialog.addEventListener('mousedown', e => { if (e.target === dialog) dialog.close(); });
    document.body.append(dialog);
    return dialog;
}

function showSettingsDialog(dialog) {
    dialog.showModal();
    dialog.focus(); // 닫기 버튼에 포커스 테두리가 먼저 생기지 않도록 함
}
