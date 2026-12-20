(function () {
  'use strict';

  var api = window.dissonance;
  var ADD_OPTIONS = [5, 10];
  var WEEKLY_LIMIT_MINUTES = 30;
  var SAVE_ERROR_DURATION_MS = 2500;

  var INFO = {
    schedule: {
      title: 'Расписание',
      items: [
        'Каждый день в 21:00 по локальному времени.',
        'Кнопки «+5 мин» и «+10 мин» сдвигают только сегодняшнее выключение.',
        'Если компьютер спал или был выключен, при включении до полуночи он выключится сразу; после полуночи таймер дождётся следующих 21:00.',
        'В 21:00 Windows завершит работу сразу — отменить выключение из приложения нельзя.',
      ],
      version: null,
    },
    rules: {
      title: 'Правила',
      items: [
        'Лимит добавленного времени — 30 минут в календарную неделю, с понедельника 00:00.',
        'Добавлять можно только по 5 или 10 минут.',
        'Таймер работает постоянно: его нельзя поставить на паузу, отключить или остановить.',
        'Окно закрывается в трей, приложение запускается вместе с Windows.',
      ],
      version: 'Dissonance Timer 1.0.0',
    },
  };

  var hoursEl = document.getElementById('hours');
  var minutesEl = document.getElementById('minutes');
  var secondsEl = document.getElementById('seconds');
  var timeGridEl = document.getElementById('time-grid');
  var shutdownRowEl = document.getElementById('shutdown-row');
  var shutdownWhenEl = document.getElementById('shutdown-when');
  var budgetEl = document.getElementById('budget');
  var addButtons = {};
  var triggers = {
    schedule: document.getElementById('open-schedule'),
    rules: document.getElementById('open-rules'),
  };
  var topActionsEl = document.querySelector('.top-actions');
  var hideButton = document.getElementById('hide-window');
  var popoverEl = document.getElementById('info-popover');
  var popoverTitleEl = document.getElementById('info-title');
  var popoverListEl = document.getElementById('info-list');
  var popoverVersionEl = document.getElementById('info-version');

  ADD_OPTIONS.forEach(function (minutes) {
    addButtons[minutes] = document.getElementById('add-' + minutes);
  });

  var current = null;
  var pending = new Set();
  var activePopover = null;
  var saveErrorActive = false;
  var saveErrorTimeout = null;

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function formatHms(remainingMs) {
    var totalSeconds = Math.floor(Math.max(0, remainingMs) / 1000);
    var hours = Math.floor(totalSeconds / 3600);
    var minutes = Math.floor((totalSeconds % 3600) / 60);
    var seconds = totalSeconds % 60;
    return { hours: pad2(hours), minutes: pad2(minutes), seconds: pad2(seconds) };
  }

  function canAdd(snapshot, minutes) {
    if (!snapshot || snapshot.overdue) return false;
    return snapshot.remainingBudget >= minutes;
  }

  function budgetText(snapshot) {
    if (snapshot.remainingBudget === 0) {
      return 'лимит исчерпан · сброс в пн';
    }
    return 'осталось ' + snapshot.remainingBudget + ' из ' + WEEKLY_LIMIT_MINUTES + ' мин';
  }

  function renderBudget(snapshot) {
    if (!snapshot || saveErrorActive) return;
    budgetEl.textContent = budgetText(snapshot);
    budgetEl.classList.toggle('is-limit', snapshot.remainingBudget === 0);
  }

  function describeAddButton(minutes, snapshot) {
    if (pending.has(minutes)) {
      return 'Добавляем время…';
    }
    if (snapshot.overdue) {
      return 'Время выключения наступило';
    }
    if (snapshot.remainingBudget === 0) {
      return 'Недельный лимит 30 минут исчерпан. Сброс в понедельник в 00:00';
    }
    if (snapshot.remainingBudget < minutes) {
      return 'Осталось ' + snapshot.remainingBudget + ' мин до конца недели';
    }
    return 'Добавить ' + minutes + ' минут к сегодняшнему выключению';
  }

  function renderButtons(snapshot) {
    ADD_OPTIONS.forEach(function (minutes) {
      var button = addButtons[minutes];
      if (!button) return;
      var disabled = pending.has(minutes) || !canAdd(snapshot, minutes);
      var description = describeAddButton(minutes, snapshot);
      button.disabled = disabled;
      button.setAttribute('aria-label', description);
      button.title = description;
    });
  }

  function render(snapshot) {
    if (!snapshot) return;
    current = snapshot;

    var parts = formatHms(snapshot.remainingMs);
    hoursEl.textContent = parts.hours;
    minutesEl.textContent = parts.minutes;
    secondsEl.textContent = parts.seconds;
    timeGridEl.setAttribute(
      'aria-label',
      snapshot.overdue
        ? 'Выключение'
        : 'До выключения ' + parts.hours + ':' + parts.minutes + ':' + parts.seconds
    );

    shutdownRowEl.classList.toggle('is-overdue', Boolean(snapshot.overdue));
    shutdownWhenEl.textContent = snapshot.overdue
      ? 'выключение…'
      : 'сегодня в ' + snapshot.deadlineTime;

    renderBudget(snapshot);
    renderButtons(snapshot);
  }

  function clearSaveError() {
    if (saveErrorTimeout !== null) {
      clearTimeout(saveErrorTimeout);
      saveErrorTimeout = null;
    }
    saveErrorActive = false;
    budgetEl.classList.remove('is-error');
  }

  function showSaveError() {
    saveErrorActive = true;
    if (saveErrorTimeout !== null) {
      clearTimeout(saveErrorTimeout);
    }
    budgetEl.classList.remove('is-limit');
    budgetEl.classList.add('is-error');
    budgetEl.textContent = 'не удалось сохранить';
    saveErrorTimeout = setTimeout(function () {
      saveErrorTimeout = null;
      saveErrorActive = false;
      budgetEl.classList.remove('is-error');
      renderBudget(current);
    }, SAVE_ERROR_DURATION_MS);
  }

  function refreshAfterFailure(showError) {
    if (showError) showSaveError();
    return Promise.resolve()
      .then(function () {
        return api.getSnapshot();
      })
      .then(
        function (snapshot) {
          if (snapshot) render(snapshot);
        },
        function () {
          showSaveError();
          if (current) render(current);
        }
      );
  }

  function handleAdd(minutes) {
    if (pending.has(minutes) || !canAdd(current, minutes)) {
      return Promise.resolve();
    }

    pending.add(minutes);
    render(current);

    return Promise.resolve()
      .then(function () {
        return api.addTime(minutes);
      })
      .then(
        function (result) {
          pending.delete(minutes);
          if (result && result.ok) {
            clearSaveError();
            render(result.snapshot);
            return undefined;
          }
          var reason = result && result.reason;
          return refreshAfterFailure(reason === 'save_failed');
        },
        function () {
          pending.delete(minutes);
          return refreshAfterFailure(true);
        }
      );
  }

  function fillPopover(name) {
    var info = INFO[name];
    popoverTitleEl.textContent = info.title;
    popoverListEl.replaceChildren();
    info.items.forEach(function (text) {
      var item = document.createElement('li');
      item.textContent = text;
      popoverListEl.appendChild(item);
    });
    if (info.version) {
      popoverVersionEl.textContent = info.version;
      popoverVersionEl.hidden = false;
    } else {
      popoverVersionEl.textContent = '';
      popoverVersionEl.hidden = true;
    }
  }

  function setTriggerState(name, expanded) {
    var trigger = triggers[name];
    if (!trigger) return;
    trigger.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    trigger.setAttribute('aria-controls', 'info-popover');
  }

  function closePopover(returnFocus) {
    var openedName = activePopover;
    if (!openedName) return;
    activePopover = null;
    popoverEl.hidden = true;
    setTriggerState(openedName, false);
    if (returnFocus && triggers[openedName]) {
      triggers[openedName].focus();
    }
  }

  function openPopover(name) {
    if (!INFO[name]) return;
    if (activePopover === name) {
      closePopover(true);
      return;
    }
    if (activePopover) {
      setTriggerState(activePopover, false);
    }
    activePopover = name;
    fillPopover(name);
    setTriggerState(name, true);
    popoverEl.hidden = false;
    popoverEl.focus();
  }

  function bindEvents() {
    Object.keys(triggers).forEach(function (name) {
      triggers[name].addEventListener('click', function () {
        openPopover(name);
      });
    });

    ADD_OPTIONS.forEach(function (minutes) {
      addButtons[minutes].addEventListener('click', function () {
        handleAdd(minutes);
      });
    });

    hideButton.addEventListener('click', function () {
      api.hideWindow();
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && activePopover) {
        event.preventDefault();
        closePopover(true);
      }
    });

    document.addEventListener(
      'pointerdown',
      function (event) {
        if (!activePopover) return;
        var target = event.target;
        if (popoverEl.contains(target)) return;
        if (topActionsEl && topActionsEl.contains(target)) return;
        closePopover(false);
      },
      true
    );

    window.addEventListener('contextmenu', function (event) {
      event.preventDefault();
    });

    window.addEventListener('dragstart', function (event) {
      event.preventDefault();
    });
  }

  function start() {
    if (!api) return;
    bindEvents();
    api.onSnapshot(render);
    Promise.resolve()
      .then(function () {
        return api.getSnapshot();
      })
      .then(
        function (snapshot) {
          render(snapshot);
        },
        function () {
          // The next pushed snapshot will paint the window.
        }
      );
  }

  start();
})();
