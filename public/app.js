document.addEventListener('DOMContentLoaded', function () {
  fetch('/api/ping').catch(function () {});

  var chats = [];
  try {
    chats = JSON.parse(localStorage.getItem('iyed_ai_v2') || '[]');
  } catch (e) {
    chats = [];
  }

  var currentChatId = null;
  var attachedImage = null;
  var recognition = null;
  var isRecording = false;

  var drawer = document.getElementById('drawer');
  var historyList = document.getElementById('historyList');
  var chatArea = document.getElementById('chatArea');
  var msgInput = document.getElementById('msgInput');
  var sendBtn = document.getElementById('sendBtn');
  var fileInput = document.getElementById('fileInput');
  var previewBar = document.getElementById('previewBar');
  var previewImg = document.getElementById('previewImg');
  var micBtn = document.getElementById('micBtn');

  document.getElementById('historyBtn').addEventListener('click', function () {
    drawer.classList.toggle('open');
  });

  document.getElementById('newChatBtn').addEventListener('click', function () {
    currentChatId = null;
    drawer.classList.remove('open');
    renderMessages([]);
    renderHistory();
  });

  document.getElementById('imgBtn').addEventListener('click', function () {
    fileInput.click();
  });

  document.getElementById('removeImgBtn').addEventListener('click', clearImage);

  fileInput.addEventListener('change', function (e) {
    var file = e.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      var res = reader.result;
      attachedImage = {
        dataUrl: res,
        base64: res.split(',')[1],
        mime: file.type
      };
      previewImg.src = res;
      previewBar.style.display = 'flex';
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  });

  function clearImage() {
    attachedImage = null;
    previewBar.style.display = 'none';
  }

  micBtn.addEventListener('click', function () {
    var SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      alert('المتصفح لا يدعم الإدخال الصوتي.');
      return;
    }
    if (isRecording && recognition) {
      recognition.stop();
      return;
    }
    recognition = new SpeechRec();
    recognition.lang = 'ar-SA';
    recognition.interimResults = false;
    recognition.onstart = function () {
      isRecording = true;
      micBtn.classList.add('recording');
    };
    recognition.onend = function () {
      isRecording = false;
      micBtn.classList.remove('recording');
    };
    recognition.onresult = function (event) {
      var text = event.results[0][0].transcript;
      msgInput.value = (msgInput.value ? msgInput.value + ' ' : '') + text;
      autoResize();
    };
    recognition.start();
  });

  function autoResize() {
    msgInput.style.height = 'auto';
    msgInput.style.height = Math.min(msgInput.scrollHeight, 120) + 'px';
  }

  msgInput.addEventListener('input', autoResize);
  msgInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });

  sendBtn.addEventListener('click', sendMessage);

  function speakText(text) {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    var fence = new RegExp('\\x60\\x60\\x60[\\s\\S]*?\\x60\\x60\\x60', 'g');
    var utter = new SpeechSynthesisUtterance(text.replace(fence, ''));
    utter.lang = 'ar-SA';
    window.speechSynthesis.speak(utter);
  }

  function formatText(text) {
    var safe = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    var blockRe = new RegExp('\\x60\\x60\\x60(\\w*)\\n?([\\s\\S]*?)\\x60\\x60\\x60', 'g');
    return safe
      .replace(blockRe, function (_, lang, code) {
        return '<pre><button class="code-copy" type="button">نسخ</button><code>' + code.trim() + '</code></pre>';
      })
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/\n/g, '<br>');
  }

  function saveChats() {
    try {
      localStorage.setItem('iyed_ai_v2', JSON.stringify(chats.slice(0, 20)));
    } catch (e) {}
    renderHistory();
  }

  function renderHistory() {
    historyList.innerHTML = '';
    chats.forEach(function (chat) {
      var item = document.createElement('div');
      item.className = 'hist-item' + (chat.id === currentChatId ? ' active' : '');

      var title = document.createElement('span');
      title.className = 'hist-text';
      title.textContent = chat.title;
      title.addEventListener('click', function () {
        currentChatId = chat.id;
        drawer.classList.remove('open');
        renderMessages(chat.messages);
        renderHistory();
      });

      var del = document.createElement('span');
      del.className = 'hist-del';
      del.textContent = '✕';
      del.addEventListener('click', function (e) {
        e.stopPropagation();
        chats = chats.filter(function (c) { return c.id !== chat.id; });
        if (currentChatId === chat.id) {
          currentChatId = null;
          renderMessages([]);
        }
        saveChats();
      });

      item.appendChild(title);
      item.appendChild(del);
      historyList.appendChild(item);
    });
  }

  function renderMessages(messages) {
    chatArea.innerHTML = '';
    if (!messages.length) {
      var welcome = document.createElement('div');
      welcome.className = 'welcome';
      welcome.innerHTML =
        '<div class="welcome-ring">I</div>' +
        '<h1>كيف يمكنني مساعدتك اليوم؟</h1>';

      var grid = document.createElement('div');
      grid.className = 'sug-grid';
      var prompts = [
        'اشرح لي فكرة معقدة بأسلوب بسيط',
        'ارسم لي سيارة رياضية سوداء تحت المطر وأضواء النيون',
        'اكتب لي كود موقع تعريفي احترافي بملف واحد',
        'أعطني 5 أفكار محتوى ناجحة لليوتيوب وتيك توك'
      ];
      prompts.forEach(function (p) {
        var card = document.createElement('div');
        card.className = 'sug-card';
        card.textContent = p;
        card.addEventListener('click', function () {
          msgInput.value = p;
          sendMessage();
        });
        grid.appendChild(card);
      });
      welcome.appendChild(grid);
      chatArea.appendChild(welcome);
      return;
    }

    messages.forEach(function (m) {
      var row = document.createElement('div');
      row.className = 'msg-row ' + (m.role === 'user' ? 'user' : 'model');

      var bubble = document.createElement('div');
      bubble.className = 'bubble';
      bubble.innerHTML = formatText(m.text || '');

      bubble.querySelectorAll('.code-copy').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var code = btn.nextElementSibling.textContent;
          navigator.clipboard.writeText(code);
          btn.textContent = 'تم النسخ';
          setTimeout(function () { btn.textContent = 'نسخ'; }, 1500);
        });
      });

      if (m.imageDataUrl || m.imageUrl) {
        var img = document.createElement('img');
        img.className = 'msg-img';
        img.src = m.imageDataUrl || m.imageUrl;
        bubble.appendChild(img);
      }

      row.appendChild(bubble);

      if (m.role === 'model' && m.text !== 'جاري التفكير...') {
        var actions = document.createElement('div');
        actions.className = 'msg-actions';

        var copyBtn = document.createElement('button');
        copyBtn.className = 'mini-btn';
        copyBtn.textContent = 'نسخ';
        copyBtn.addEventListener('click', function () {
          navigator.clipboard.writeText(m.text || '');
          copyBtn.textContent = 'تم النسخ';
          setTimeout(function () { copyBtn.textContent = 'نسخ'; }, 1500);
        });
        actions.appendChild(copyBtn);

        var speakBtn = document.createElement('button');
        speakBtn.className = 'mini-btn';
        speakBtn.textContent = 'استماع';
        speakBtn.addEventListener('click', function () {
          speakText(m.text || '');
        });
        actions.appendChild(speakBtn);

        if (m.imageUrl) {
          var dl = document.createElement('a');
          dl.className = 'mini-btn';
          dl.href = m.imageUrl;
          dl.download = 'iyed-ai.png';
          dl.target = '_blank';
          dl.textContent = 'تحميل الصورة';
          actions.appendChild(dl);
        }
        row.appendChild(actions);
      }

      chatArea.appendChild(row);
    });
    chatArea.scrollTop = chatArea.scrollHeight;
  }

  async function sendMessage() {
    var text = msgInput.value.trim();
    if (!text && !attachedImage) return;

    if (!currentChatId) {
      currentChatId = Date.now().toString();
      chats.unshift({ id: currentChatId, title: text || 'صورة', messages: [] });
    }
    var chat = chats.find(function (c) { return c.id === currentChatId; });

    chat.messages.push({
      role: 'user',
      text: text || 'حلل هذه الصورة',
      imageBase64: attachedImage ? attachedImage.base64 : null,
      imageMime: attachedImage ? attachedImage.mime : null,
      imageDataUrl: attachedImage ? attachedImage.dataUrl : null
    });

    msgInput.value = '';
    msgInput.style.height = 'auto';
    clearImage();
    renderMessages(chat.messages.concat([{ role: 'model', text: 'جاري التفكير...' }]));
    sendBtn.disabled = true;

    try {
      var res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: chat.messages.map(function (m) {
            return {
              role: m.role,
              text: m.text,
              imageBase64: m.imageBase64,
              imageMime: m.imageMime
            };
          })
        })
      });
      var rawText = await res.text();
      var data;
      try {
        data = JSON.parse(rawText);
      } catch (_) {
        throw new Error('الخادم قيد إعادة التشغيل أو غير جاهز (' + res.status + ').');
      }
      if (!res.ok) {
        chat.messages.push({ role: 'model', text: 'حدث خطأ: ' + (data.error || 'حاول مجدداً') });
      } else {
        chat.messages.push({
          role: 'model',
          text: data.text || '',
          imageUrl: data.imageUrl || null
        });
      }
    } catch (e) {
      chat.messages.push({ role: 'model', text: 'تعذر الاتصال: ' + e.message });
    } finally {
      sendBtn.disabled = false;
      saveChats();
      renderMessages(chat.messages);
    }
  }

  renderHistory();
  renderMessages([]);
});
