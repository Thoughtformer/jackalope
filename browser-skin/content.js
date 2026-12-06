(() => {
  if (document.getElementById("duckalope-stage")) return;

  const fontStyle = document.createElement("style");
  fontStyle.textContent = `@font-face { font-family: 'Duckalope Pixel'; src: url("${chrome.runtime.getURL("jackalope-pixel.ttf")}") format('truetype'); font-display: swap; }`;
  document.head.appendChild(fontStyle);

  // Build Main Minimalist Stage
  const stage = document.createElement("div");
  stage.id = "duckalope-stage";
  stage.setAttribute("data-duck-theme", "yellow");
  stage.innerHTML = `
    <div id="duckalope-topbar">
      <div class="duck-brand">
        <strong>D.U.C.K.A.L.O.P.E</strong>
        <span>(Daily Utility for Clarifying Knowledge, Architecture, Layouts, & Overly Puzzling Errors)</span>
      </div>
      <div class="duck-controls">
        <button class="duck-btn" id="duck-theme-btn" title="Switch Yellow / Green Theme">Green Theme</button>
        <button class="duck-btn" id="duck-new-btn">+ New</button>
        <button class="duck-btn" id="duck-chats-btn">Chats</button>
        <button class="duck-btn" id="duck-history-btn">History</button>
        <button class="duck-btn" id="duck-minimize-btn">Raw UI</button>
      </div>
    </div>

    <div id="duckalope-center">
      <div id="duckalope-bubble"></div>
      <div id="duckalope-bubble-tail"></div>
      <div id="duckalope-mascot"></div>
    </div>

    <div id="duckalope-input-wrap">
      <textarea id="duckalope-input" rows="1" aria-label="Ask the duck; Enter to send, Shift+Enter for a new line"></textarea>
      <button id="duckalope-send">Ask</button>
    </div>
  `;

  // Build History Modal
  const historyModal = document.createElement("div");
  historyModal.id = "duckalope-history-modal";
  historyModal.innerHTML = `
    <div id="duckalope-history-box">
      <div id="duckalope-history-header">
        <span id="duck-history-title">DIALOG HISTORY</span>
        <button class="duck-btn" id="duck-history-close">Close</button>
      </div>
      <div id="duckalope-history-log"></div>
      <div id="duckalope-chat-list" hidden></div>
    </div>
  `;

  // Restore button when minimized to raw ChatGPT UI
  const restoreBtn = document.createElement("button");
  restoreBtn.id = "duckalope-restore-btn";
  restoreBtn.textContent = "Open D.U.C.K.A.L.O.P.E";

  document.body.appendChild(stage);
  document.body.appendChild(historyModal);
  document.body.appendChild(restoreBtn);

  const bubble = document.getElementById("duckalope-bubble");
  const mascot = document.getElementById("duckalope-mascot");
  const input = document.getElementById("duckalope-input");
  const sendBtn = document.getElementById("duckalope-send");
  const historyLog = document.getElementById("duckalope-history-log");
  const chatList = document.getElementById("duckalope-chat-list");
  const themeBtn = document.getElementById("duck-theme-btn");

  const greeting = "Quack, quack. Tell me-QUAACK what you're having-QUACKKK trouble with or QUACKK-quack-stuck on or I'll QUACK again!!";
  const standbyMessages = ["translating duckalope speak...", "condensing question for duckalpe's tiny brain...", "considering your ducked up question...", "consulting his mythical majesty...", "duck around an find out...", "filtering out the quackery...", "please hold... tuning antlers...", "channeling legendary powers...", "fowl play in progress...", "wingin' it...", "quacking the code...", "ruffling a few feathers...", "quack-ulating the best answer...", "waddling through the data..."];
  const emptyMessages = ["What the duck do you need now?", "Go on, take a quack at it!", "Ask me anything, I know everything, I also have antlers...", "Your questions are my bread. FEED ME!", "Toss a thought into the pond...", "What can this magical creature muster for you?", "Ask me something before I get distracted by my reflection...", "Two species, one brain cell, legendary answers.", "Speak now or forever hold your quack!"];
  const timeoutMessages = ["Waddled too slow. The request timed out :( ", "Lost in the marsh. We timed out looking for that answer.", "Paddled in circles for too long. Hit retry to get us back on track."];
  const errorMessages = ["Got stuck in the tall grass. Let's give it another shot.", "Paused to graze and forgot what we were doing. Try asking again."];
  const offlineMessages = ["No pond signal. Check your internet connection and try again.", "We’ve wandered off the grid. Reconnect to the internet so we can quack back.", "Migrated offline. Check your connection and give it another go."];
  const busyMessages = ["Too many ducks in the pond! Give us a second and try again.", "The herd is stampeding. We’re a little overloaded right now—try again shortly."];
  const previousChoices = {};
  function pick(category, list) {
    const key = `duckalope-last-${category}`;
    let previous = previousChoices[category];
    try { previous = sessionStorage.getItem(key) || previous; } catch (_) {}
    let index = Math.floor(Math.random() * list.length);
    if (list[index] === previous) index = (index + 1) % list.length;
    const choice = list[index];
    previousChoices[category] = choice;
    try { sessionStorage.setItem(key, choice); } catch (_) {}
    return choice;
  }
  function rotatePlaceholder() {
    if (!input.value) input.placeholder = pick('empty', emptyMessages);
  }
  rotatePlaceholder();
  setInterval(rotatePlaceholder, 5000);
  let standbyTimer = null;

  function stopStandby() {
    if (standbyTimer) clearInterval(standbyTimer);
    standbyTimer = null;
  }

  function startStandby() {
    stopStandby();
    function show() {
      bubble.textContent = pick('standby', standbyMessages);
    }
    show();
    startTalkingAnimation();
    standbyTimer = setInterval(show, 3500);
  }

  // --- Sprite Setup (Transparent Background + Talking-Only Animation) ---
  // Inclusive frame bounds in the transparent 1774 × 887 sprite sheets.
  const FRAME_POSITIONS = {
    yellow: [[70, 145, 541, 794], [648, 145, 1125, 794], [1175, 145, 1707, 794]],
    green: [[72, 125, 537, 774], [657, 125, 1124, 774], [1203, 125, 1723, 774]]
  };

  const MOTION_POSITIONS = {
    yellow: [[86,57,458,647],[629,90,1001,647],[1172,79,1544,647],[1716,79,2088,647]],
    green: [[105,76,476,620],[648,107,1000,620],[1190,81,1544,620],[1732,83,2087,620]]
  };
  const CLOSED_FLAP = { yellow: [243,124,1061,1117], green: [239,127,1072,1084] };
  const TALK_SEQUENCES = [
    [0,2,0,2,3,4,3,4,3,4,0], [0,2,0,2,5,6,5,6,5,6,0],
    [0,2,1,2,3,4,3,4,0], [0,1,5,6,5,6,0],
    [1,7,1,7,1,7,0], [0,2,0,2,0,2,0]
  ];

  const spriteCache = {};
  let currentTheme = "yellow";

  function setFrame(idx) {
    const frames = spriteCache[currentTheme];
    if (frames) mascot.style.backgroundImage = `url("${frames[idx] || frames[0]}")`;
  }

  function loadSpriteTheme(themeName) {
    currentTheme = themeName;
    stage.setAttribute("data-duck-theme", themeName);
    historyModal.setAttribute("data-duck-theme", themeName);
    restoreBtn.setAttribute("data-duck-theme", themeName);
    themeBtn.textContent = themeName === "yellow" ? "Green Theme" : "Yellow Theme";

    if (spriteCache[themeName]) {
      setFrame(0);
      return;
    }

    function imageFile(file) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = chrome.runtime.getURL(file);
      });
    }
    Promise.all([imageFile(`sprite-${themeName}.png`), imageFile(`motion-${themeName}.png`), imageFile(`flap-closed-${themeName}.png`)]).then(([sprite, motion, closed]) => {
      function crop(img, [left, top, right, bottom], referenceHeight) {
        const frame = document.createElement("canvas");
        frame.width = frame.height = 168;
        const frameContext = frame.getContext("2d");
        frameContext.imageSmoothingEnabled = false;
        const width = right - left + 1;
        const height = bottom - top + 1;
        const scale = 156 / referenceHeight;
        frameContext.drawImage(img, left, top, width, height,
          (168 - width * scale) / 2, (168 - height * scale) / 2,
          width * scale, height * scale);
        return frame.toDataURL("image/png");
      }
      spriteCache[themeName] = [
        ...FRAME_POSITIONS[themeName].map(box => crop(sprite, box, 650)),
        ...MOTION_POSITIONS[themeName].map(box => crop(motion, box, themeName === "yellow" ? 591 : 545)),
        crop(closed, CLOSED_FLAP[themeName], themeName === "yellow" ? 994 : 958)
      ];
      if (currentTheme === themeName) setFrame(0);
    });
  }

  let talkInterval = null;
  function startTalkingAnimation() {
    if (talkInterval) return;
    let sequence = [], step = 0;
    talkInterval = setInterval(() => {
      if (step >= sequence.length) {
        sequence = TALK_SEQUENCES[Math.floor(Math.random() * TALK_SEQUENCES.length)];
        step = 0;
      }
      setFrame(sequence[step++]);
    }, 140);
  }

  function stopTalkingAnimation() {
    if (talkInterval) {
      clearInterval(talkInterval);
      talkInterval = null;
    }
    setFrame(0); // Return to complete stillness
  }

  // --- Response display ---
  let streamActive = false;
  let replyTextElement = null;
  let replyImagesElement = null;
  let displayedImages = "";

  function showReply(text, images, isGenerating) {
    streamActive = isGenerating;
    if (!replyTextElement || !bubble.contains(replyTextElement)) {
      replyTextElement = document.createElement("div");
      replyImagesElement = document.createElement("div");
      replyImagesElement.className = "duckalope-reply-images";
      bubble.replaceChildren(replyTextElement, replyImagesElement);
      displayedImages = "";
    }
    if (replyTextElement.textContent !== text) replyTextElement.textContent = text;
    const imageKey = JSON.stringify(images);
    if (imageKey !== displayedImages) {
      replyImagesElement.replaceChildren();
      for (const image of images) {
        const img = document.createElement("img");
        img.src = image.src;
        img.alt = image.alt || "Image in ChatGPT response";
        if (image.referrerPolicy) img.referrerPolicy = image.referrerPolicy;
        replyImagesElement.appendChild(img);
      }
      displayedImages = imageKey;
    }
    bubble.scrollTop = bubble.scrollHeight;
    bubble.classList.toggle("typing", isGenerating);
    if (isGenerating) startTalkingAnimation();
    else stopTalkingAnimation();
  }

  function resetSpeech(initialMessage = "") {
    stopStandby();
    streamActive = false;
    bubble.textContent = initialMessage;
    bubble.classList.remove("typing");
    stopTalkingAnimation();
  }

  // Initialize sprite and greeting
  loadSpriteTheme("yellow");
  resetSpeech(greeting);

  // --- Bridge to Underlying ChatGPT DOM ---
  function sendToChatGPT(text) {
    const editor =
      document.querySelector("#prompt-textarea") ||
      document.querySelector('[contenteditable="true"]');
    if (!editor) {
      failWaiting('error', errorMessages);
      return;
    }

    editor.focus();
    document.execCommand("selectAll", false, null);
    document.execCommand("insertText", false, text);

    requestAnimationFrame(() => {
      const nativeSend =
        document.querySelector('[data-testid="send-button"]') ||
        document.querySelector('button[aria-label*="Send"]');
      if (nativeSend && !nativeSend.disabled) {
        nativeSend.click();
      } else {
        editor.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true })
        );
      }
    });
  }

  // Watch for incoming assistant replies
  let lastSeenReply = "";
  let lastSeenImages = "";
  let awaitingReplyAfter = null;
  let navigationPending = false;
  let navigationOldTurns = new Set();
  let navigationUrl = location.href;
  let navigationStarted = 0;
  let openHistoryAfterNavigation = false;
  let navigationTarget = null;
  let existingAlerts = new Set();
  let suppressedReply = null;

  function failWaiting(category, messages) {
    const turns = assistantTurns();
    const latest = turns[turns.length - 1];
    suppressedReply = latest ? { key: turnKey(latest), text: replyText(latest), images: JSON.stringify(replyImages(latest)) } : null;
    awaitingReplyAfter = null;
    resetSpeech(pick(category, messages));
  }

  function assistantTurns() {
    return document.querySelectorAll('[data-message-author-role="assistant"], [data-chatgpt-assistant-response]');
  }

  function replyText(turn) {
    const body = turn.querySelector('[data-response-body], [data-markdown-text-style="assistant-message"]');
    if (turn.hasAttribute('data-chatgpt-assistant-response') && !body) return "";
    return (body || turn).innerText.replace(/^\s*ChatGPT said:\s*/i, "").trim();
  }

  function replyImages(turn) {
    const body = turn.querySelector('[data-response-body]') || turn;
    return [...body.querySelectorAll('img')].filter(img => {
      if (img.closest('[data-d-component="favicon"], [role="presentation"]')) return false;
      if (img.naturalWidth && img.naturalHeight && (img.naturalWidth < 64 || img.naturalHeight < 64)) return false;
      return /^(https?:|blob:|data:image\/)/i.test(img.currentSrc || img.src || '');
    }).map(img => ({src: img.currentSrc || img.src, alt: img.alt, referrerPolicy: img.referrerPolicy}));
  }

  function turnKey(turn) {
    return turn.getAttribute('data-chatgpt-search-message-ids') || turn.getAttribute('data-message-id') || turn;
  }

  function pollReplies() {
    const turns = assistantTurns();
    const isGenerating = Boolean(document.querySelector('[data-testid="stop-button"]'));

    if (awaitingReplyAfter && !navigator.onLine) {
      failWaiting('offline', offlineMessages);
      return;
    }
    if (awaitingReplyAfter) {
      const alerts = document.querySelectorAll('[role="alert"]');
      for (const alert of alerts) {
        const text = alert.innerText || "";
        if (existingAlerts.has(text)) continue;
        if (/rate limit|too many requests|too many messages|capacity|server is busy/i.test(text)) failWaiting('busy', busyMessages);
        else if (/timed? out|timeout/i.test(text)) failWaiting('timeout', timeoutMessages);
        else if (/network error|connection (?:lost|failed|error)|failed to fetch|offline/i.test(text)) failWaiting('offline', offlineMessages);
        else if (/something went wrong|error generating|failed to (?:generate|respond|send)/i.test(text)) failWaiting('error', errorMessages);
        else continue;
        return;
      }
    }

    if (navigationPending) {
      if (openHistoryAfterNavigation && location.pathname !== navigationTarget) return;
      if (turns.length && [...turns].every(turn => navigationOldTurns.has(turnKey(turn)))) return;
      if (openHistoryAfterNavigation && !turns.length && !document.querySelector('[data-user-message-bubble="true"], [data-message-author-role="user"]') && Date.now() - navigationStarted < 5000) return;
      navigationPending = false;
      navigationOldTurns.clear();
      navigationUrl = location.href;
      if (openHistoryAfterNavigation && location.pathname === navigationTarget) {
        openHistoryAfterNavigation = false;
        showHistory();
      }
    } else if (location.href !== navigationUrl) {
      navigationUrl = location.href;
      if (!awaitingReplyAfter) {
        lastSeenReply = "";
        lastSeenImages = "";
        resetSpeech();
      }
    }

    if (turns.length > 0) {
      const latestTurn = turns[turns.length - 1];
      const text = replyText(latestTurn);
      const images = replyImages(latestTurn);
      const imageKey = JSON.stringify(images);
      if (suppressedReply && turnKey(latestTurn) === suppressedReply.key && text === suppressedReply.text && imageKey === suppressedReply.images) return;
      suppressedReply = null;
      if (awaitingReplyAfter && turnKey(latestTurn) === awaitingReplyAfter.key && text === awaitingReplyAfter.text && imageKey === awaitingReplyAfter.images) {
        return;
      }

      if ((text || images.length) && (text !== lastSeenReply || imageKey !== lastSeenImages || isGenerating !== streamActive)) {
        awaitingReplyAfter = null;
        stopStandby();
        lastSeenReply = text;
        lastSeenImages = imageKey;
        showReply(text, images, isGenerating);
      }
    }
  }

  setInterval(pollReplies, 120);
  new MutationObserver(records => {
    if (records.every(record => stage.contains(record.target) || historyModal.contains(record.target) || restoreBtn.contains(record.target))) return;
    pollReplies();
  }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['src', 'srcset'] });

  // --- UI Event Listeners ---
  function handleSend() {
    const val = input.value.trim();
    if (!val) return;
    suppressedReply = null;
    input.value = "";
    rotatePlaceholder();
    input.style.height = "auto";
    const turns = assistantTurns();
    const previous = turns[turns.length - 1];
    awaitingReplyAfter = previous ? { key: turnKey(previous), text: replyText(previous), images: JSON.stringify(replyImages(previous)) } : { key: null, text: "", images: "[]" };
    existingAlerts = new Set([...document.querySelectorAll('[role="alert"]')].map(alert => alert.innerText || ""));
    lastSeenReply = "";
    lastSeenImages = "";
    resetSpeech();
    streamActive = true;
    startStandby();
    sendToChatGPT(val);
  }

  sendBtn.addEventListener("click", handleSend);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  });

  // Auto-grow textarea
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 140) + "px";
  });

  // Toggle Yellow / Green Duck Theme
  themeBtn.addEventListener("click", () => {
    loadSpriteTheme(currentTheme === "yellow" ? "green" : "yellow");
  });

  // History Modal: reads the full conversation from the underlying ChatGPT thread
  function showHistory() {
    document.getElementById("duck-history-title").textContent = "DIALOG HISTORY";
    historyLog.innerHTML = "";
    chatList.hidden = true;
    historyLog.hidden = false;
    const turns = document.querySelectorAll('[data-message-author-role], [data-user-message-bubble="true"], [data-chatgpt-assistant-response]');
    if (turns.length === 0) {
      historyLog.innerHTML = `<div class="hist-text" style="color:var(--muted)">No messages in this session yet.</div>`;
    } else {
      turns.forEach((turn) => {
        const role = turn.getAttribute("data-message-author-role") || (turn.hasAttribute('data-chatgpt-assistant-response') ? 'assistant' : 'user');
        const text = role === 'assistant' ? replyText(turn) : turn.innerText.trim();
        if (!text) return;
        const entry = document.createElement("div");
        entry.className = "hist-entry";
        entry.innerHTML = `
          <div class="hist-role ${role === "assistant" ? "duck" : ""}">
            ${role === "assistant" ? "D.U.C.K.A.L.O.P.E" : "YOU"}
          </div>
          <div class="hist-text"></div>
        `;
        entry.querySelector(".hist-text").textContent = text;
        historyLog.appendChild(entry);
      });
    }
    historyModal.classList.add("open");
  }
  document.getElementById("duck-history-btn").addEventListener("click", showHistory);
  document.getElementById("duck-history-close").addEventListener("click", () => historyModal.classList.remove("open"));
  function beginNavigation() {
    suppressedReply = null;
    openHistoryAfterNavigation = false;
    navigationTarget = null;
    navigationOldTurns = new Set([...assistantTurns()].map(turnKey));
    navigationPending = true;
    navigationStarted = Date.now();
    navigationUrl = location.href;
    awaitingReplyAfter = null;
    lastSeenReply = "";
    lastSeenImages = "";
    rotatePlaceholder();
    resetSpeech();
    historyModal.classList.remove("open");
  }
  document.getElementById("duck-chats-btn").addEventListener("click", () => {
    document.getElementById("duck-history-title").textContent = "CHATS";
    chatList.replaceChildren();
    const seen = new Set();
    for (const link of document.querySelectorAll('a[href*="/c/"]')) {
      const href = link.getAttribute('href');
      if (!href || seen.has(href)) continue;
      seen.add(href);
      const button = document.createElement('button');
      button.className = 'duck-btn';
      button.textContent = link.getAttribute('aria-label') || link.textContent.trim();
      button.addEventListener('click', () => {
        const path = new URL(href, location.href).pathname;
        if (path === location.pathname) {
          showHistory();
          return;
        }
        beginNavigation();
        openHistoryAfterNavigation = true;
        navigationTarget = path;
        link.click();
      });
      chatList.appendChild(button);
    }
    if (!seen.size) chatList.textContent = 'No chats are currently visible in the ChatGPT sidebar.';
    historyLog.hidden = true;
    chatList.hidden = false;
    historyModal.classList.add('open');
  });
  document.getElementById("duck-minimize-btn").addEventListener("click", () => {
    stage.classList.add("hidden");
    restoreBtn.style.display = "block";
  });
  restoreBtn.addEventListener("click", () => {
    stage.classList.remove("hidden");
    restoreBtn.style.display = "none";
  });
  document.getElementById("duck-new-btn").addEventListener("click", () => {
    const newChat = document.querySelector('button[aria-label="New chat"]') || [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'New chat');
    beginNavigation();
    if (newChat) newChat.click();
    else window.location.href = "https://chatgpt.com/";
  });
})();
