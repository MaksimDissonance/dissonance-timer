# Dissonance Timer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Собрать и упаковать Windows-приложение Dissonance Timer, которое каждый день выключает ПК в 21:00, позволяет добавлять только 5 или 10 минут в пределах 30 минут в неделю и не имеет функций остановки или отключения таймера.

**Architecture:** Electron-оболочка (`src/main.js`, `src/preload.js`) и Vanilla HTML/CSS/JS-интерфейс (`src/renderer/`) используют чистую логику расписания (`src/schedule.js`), дисковое хранилище (`src/state-store.js`), оркестратор (`src/timer-controller.js`) и Windows-интеграцию (`src/windows-integration.js`). Основной таймер в приложении вызывает `shutdown.exe /s /t 0 /f`; резервная одноразовая задача Планировщика запускает тот же exe с `--scheduled-shutdown` и сверяет актуальный дедлайн перед выключением.

**Tech Stack:** Electron 45, Node.js 24 (встроенный `node --test`), Vanilla JS, electron-builder 26 (NSIS x64), playwright-core (E2E), sharp + png-to-ico (иконки), Montserrat (локальные woff2).

**Spec:** `docs/superpowers/specs/2026-12-20-dissonance-timer-design.md`

## Global Constraints

- Платформа: Windows 10/11 x64; установка per-user без прав администратора; версия приложения `1.0.0`.
- Название продукта и окна: `Dissonance Timer`; логотип — красная стилизованная `D`; никаких упоминаний Nori в интерфейсе и ресурсах.
- Базовое время выключения: `21:00:00.000` по локальному времени, каждый день.
- Недельный лимит добавленного времени: `30` минут; неделя с понедельника `00:00:00.000` по локальное время; шаги только `5` и `10` минут; сумма за неделю никогда не превышает `30`.
- В интерфейсе, трее и коде нет пользовательской функции/пункта/кнопки остановки, паузы, отмены, сброса, отключения таймера или выхода из приложения; нет вызова `shutdown /a`.
- Кнопки `▷` и точек-индикаторов бюджета нет; в интерфейсе ровно пять кнопок: часы, шестерёнка, скрыть в трей, `+5 мин`, `+10 мин`.
- Окно `528 × 272`, безрамочное, прозрачный фон, скруглённые углы; шрифт Montserrat, локальные файлы, без сети.
- Состояние: `<userData>/state.json`; `version: 1`, `weekStart: YYYY-MM-DD`, `addedByDay: { YYYY-MM-DD: минуты }`.
- Сообщения интерфейса и README — на русском; идентификаторы кода и комментарии — на английском.
- Автоматические тесты и тестовый режим (`NORI_TEST_MODE=1`) никогда не вызывают реальное выключение, не регистрируют реальную задачу Планировщика и не меняют автозапуск.
- В `src/` (main/preload/controller/modules) — CommonJS; рендерер — обычные скрипты без сборщика и без `innerHTML` с динамическими данными; тесты E2E — ESM (`.mjs`).
- Все ресурсы приложения локальные; CSP без `unsafe-inline` и сетевых источников.
- Каждый шаг «Run tests» выполняется из корня проекта; коммиты — после прохождения тестов задачи.

## Review Focus

1. **Граница дедлайна и полуночи.** В `21:00:00.000` (и в `21:00 + расширение`) добавление уже запрещено, выключение вызывается ровно один раз; в `00:00:00.000` следующего дня применяется новый дедлайн 21:00, а в понедельник — ещё и новый недельный бюджет. Тесты: `schedule.test.js` («exact deadline», «midnight rollover», «Monday reset»), `timer-controller.test.js` («shutdown fires once at exact deadline», «new day after midnight does not shut down immediately», «week rollover in running controller»), E2E «after deadline» и «deadline triggers once with running clock».
2. **Учёт недельного бюджета по дням и при повреждённом состоянии.** Сумма по всем дням недели не превышает 30; при 25 минутах `+10` недоступна, `+5` доступна; значения не кратные 5, отрицательные, ключи вне недели, сумма > 30 и чужая `weekStart` сбрасывают состояние, но не отключают таймер. Тесты: `schedule.test.js` («weekly limit across days», «25 + 10 rejected, 25 + 5 accepted», «invalid steps», «normalization rejects malformed state»), `state-store.test.js` («corrupt JSON/schema resets, base deadline survives»), E2E «additions and budget».
3. **Устаревшая резервная задача после добавления минут или сна.** Задача, сработавшая в 21:00 после переноса на 21:10, не должна выключать ПК; головной режим в 21:10/21:05 должен выключать. Тесты: `windows-integration.test.js` («task command carries exe, flag, ISO due time»), `timer-controller.test.js` («+10 reschedules fallback and moves shutdown», «stale overwritten schedule is serialized in order»), `schedule.test.js` («at 21:05 with extension 10 not overdue; at 21:10 overdue»).
4. **Сохранение и отказ записи.** После перезапуска бюджет и дедлайн сохраняются; при ошибке записи добавление не применяется ни в памяти, ни в UI, а таймер продолжает идти по прежнему дедлайну. Тесты: `state-store.test.js` («persists across instances», «write failure leaves state unchanged»), `timer-controller.test.js` («save failure returns save_failed without reschedule or emission»), E2E «persistence across restart».
5. **Закрытие окна против завершения работы ОС и отсутствие выхода.** Крестик только скрывает окно, процесс и таймер живут; обычный `app.quit()`/`before-quit` не блокируется; в меню трея нет пункта выхода. Тесты: `tray-menu.test.js` («labels contain no exit/stop/cancel», enabled states), E2E «hide to tray keeps app alive and can be shown again», «only five buttons, no exit/stop/play».

---

## File Structure

- `src/schedule.js` — чистые константы, локальные даты, нормализация, дедлайн, лимит, форматирование, снимок.
- `src/state-store.js` — `StateStore`: загрузка, нормализация при смене недели, атомарная запись, добавление времени.
- `src/windows-integration.js` — команда Планировщика, последовательная очередь перепланирования, автозапуск, вызов `shutdown.exe`.
- `src/timer-controller.js` — `initialize/tick/addTime/getSnapshot`, однократное выключение, публикация снимков.
- `src/tray-menu.js` — чистые `buildTrayTooltip` и `buildTrayMenuTemplate`.
- `src/main.js` — Electron: режимы, окно, трей, IPC, тик, single-instance, безопасность.
- `src/preload.js` — `window.dissonance`.
- `src/renderer/index.html`, `style.css`, `renderer.js`, `assets/` — интерфейс.
- `scripts/generate-icons.mjs`, `scripts/copy-fonts.mjs`, `scripts/capture-ui.mjs` — ресурсы и скриншоты.
- `tests/unit/*.test.js`, `tests/helpers/app-harness.mjs`, `tests/e2e/app.test.mjs`.
- `build/icon.svg`, `build/icon.ico`, `build/icon.png` — иконка установщика.
- `package.json`, `.gitignore`, `README.md`.

---

### Task 1: Каркас проекта и чистая логика расписания

**Files:**
- Create: `package.json`, `.gitignore`, `src/schedule.js`, `tests/unit/schedule.test.js`

**Interfaces:**
- Produces (CommonJS exports `src/schedule.js`): `SHUTDOWN_HOUR=21`, `WEEKLY_LIMIT_MINUTES=30`, `ADD_OPTIONS=[5,10]`, `STATE_VERSION=1`; `localDateKey(date): string`, `localWeekStartKey(date): string`, `createEmptyState(now): State`, `normalizeState(state, now): State`, `spentMinutes(state): number`, `extensionForDay(state, date): number`, `getSchedule(state, now): {deadline: Date, overdue: boolean, remainingMs: number, extensionMinutes: number, todayKey: string, weekStartKey: string}`, `addTime(state, now, minutes): {ok:true, state: State, schedule: Schedule} | {ok:false, reason:'invalid_step'|'deadline_passed'|'limit_exceeded'}`, `formatCountdown(ms): {hours, minutes, seconds}`, `formatClockTime(date): string`, `buildSnapshot(state, now): Snapshot`.
- `State = {version: 1, weekStart: 'YYYY-MM-DD', addedByDay: Record<string, number>}`; `Snapshot = {deadlineAt: string, deadlineTime: string, remainingMs: number, overdue: boolean, extensionMinutes: number, spentMinutes: number, remainingBudget: number, todayKey: string, weekStartKey: string}`.

- [ ] **Step 1: Создать `package.json` и `.gitignore`, инициализировать git и установить devDependencies.**

```json
{
  "name": "dissonance-timer",
  "productName": "Dissonance Timer",
  "version": "1.0.0",
  "private": true,
  "description": "Ежедневное выключение компьютера в 21:00 с ограниченным добавлением времени",
  "main": "src/main.js",
  "scripts": {
    "start": "electron .",
    "test": "node --test \"tests/unit/*.test.js\"",
    "test:e2e": "node --test \"tests/e2e/*.test.mjs\"",
    "assets": "node scripts/generate-icons.mjs && node scripts/copy-fonts.mjs",
    "capture": "node scripts/capture-ui.mjs",
    "dist": "electron-builder --win nsis --x64"
  }
}
```

```bash
git init
npm install --save-dev electron@^45.8.2 electron-builder@^26.18.0 playwright-core sharp png-to-ico @fontsource/montserrat
```

`.gitignore`: `node_modules/`, `release/`, `artifacts/`, `*.log`, `*.tmp`, `.DS_Store`. Если у git не заданы `user.name`/`user.email`, задать локально для репозитория.

- [ ] **Step 2: Написать падающие тесты `tests/unit/schedule.test.js`.**

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../../src/schedule.js');
const at = (y, mo, d, h = 0, mi = 0, s = 0, ms = 0) => new Date(y, mo - 1, d, h, mi, s, ms);
```

Обязательные тесты и утверждения:

| Тест | Действие | Ожидание |
|---|---|---|
| local keys and Monday week start | `localDateKey(at(2026,1,5,9,3))`; `localWeekStartKey` для вс 2026-12-20, пн 2026-12-21, пт 2027-01-01 | `'2027-01-05'`; `'2026-12-14'`, `'2026-12-21'`, `'2026-12-28'` |
| base schedule before and at 21:00 | `getSchedule(empty, at(2026,12,20,20,59,59))`; затем `at(2026,12,20,21,0,0)` и `.500` | до: deadline 21:00 локально, `remainingMs=1000`, `overdue=false`, `extensionMinutes=0`; в 21:00:00.000 и позже: `overdue=true`, `remainingMs=0` |
| +5 and +10 move only today's deadline | `addTime(empty, at(...,20,55), 5)`; `addTime(empty, at(...,20,50), 10)`; затем `getSchedule(result.state, at(2026,12,21,20,0))` | дедлайны 21:05 и 21:10, `remainingMs` 600000 и 1200000, `spentMinutes` 5 и 10, `addedByDay['2026-12-20']` 5 и 10; на следующий день deadline 21:00, `extensionMinutes=0`, `spentMinutes` сохраняется до смены недели |
| weekly limit across days | добавить 10 в пн 2026-12-14, 10 в ср 2026-12-16, 10 в сб 2026-12-19 в 20:00 | все `ok`; `spentMinutes=30`, `remainingBudget=0`; добавление 5 в вс 2026-12-20 20:00 → `{ok:false, reason:'limit_exceeded'}`, исходное состояние не изменено |
| 25 + 10 rejected, 25 + 5 accepted | в один день 10, 10, 5; затем 10; затем 5; затем 10 | 10 → `limit_exceeded`; 5 → `ok`, `spentMinutes=30`, бюджет 0; следующее 10 → `limit_exceeded` |
| invalid steps | для `[0,1,4,6,15,-5,5.5,'5',null,undefined,NaN]` вызвать `addTime(empty, at(...,20,0), value)` | каждый раз `{ok:false, reason:'invalid_step'}`, состояние не изменено (`assert.equal(result.state, undefined)`) |
| exact deadline forbids adding | `empty` в 21:00:00.000: `addTime(...,5)`; состояние с расширением 10 (получено в 20:00): в 21:05:00.000 `addTime(...,5)` → `ok`, дедлайн 21:15; другое состояние с расширением 10 в 21:10:00.000 → `deadline_passed` | на пустом состоянии `deadline_passed`; 21:05 не overdue и добавление работает; в 21:10 `overdue=true` и `deadline_passed` |
| midnight and Monday rollover | состояние с 30 минутами в вс 2026-12-20 20:00; `getSchedule` в 23:59:59.999 и в пн 2026-12-21 00:00:00; `normalizeState(state, monday)`; `addTime(state, monday 00:00, 10)` | в вс 23:59:59.999 дедлайн 21:30, overdue; в пн 00:00:00 дедлайн 21:00, `overdue=false`, `remainingMs=75600000`, `spentMinutes=0`, `remainingBudget=30`; `normalizeState` даёт новый объект с `weekStart='2026-12-21'`, `addedByDay={}`; добавление в пн 00:00 успешно, дедлайн 21:10 |
| normalization accepts valid and rejects malformed | `normalizeState(valid, now)`; затем испорченные варианты: `null`, `version:2`, `addedByDay: []`, значение `7`, `-5`, `0`, `2.5`, `'10'`, сумма 35 (30 + 5 по разным дням), ключ `'2026-12-13'` (вне недели), ключ `'не-дата'` | валидный возвращает тот же объект (`assert.equal(out, valid)`); каждый испорченный вариант даёт пустое состояние текущей недели (`spentMinutes=0`, `weekStart` текущий), таймер не отключается |
| countdown formatting | `formatCountdown` для `-5000, 0, 999, 1000, 59999, 60000, 3599999, 3600000, 75600000, 75661000` | `00:00:00`, `00:00:00`, `00:00:00`, `00:00:01`, `00:00:59`, `00:01:00`, `00:59:59`, `01:00:00`, `21:00:00`, `21:01:01`; значения — строки из двух цифр |
| clock time and snapshot | `formatClockTime(at(2026,12,20,21,5))`, `at(...,0,7)`; `buildSnapshot(empty, at(2026,12,20,20,55))`; `buildSnapshot(stateAfterAdd10, at(2026,12,20,20,55))` | `'21:05'`, `'00:07'`; снимок пустого: `deadlineTime:'21:00'`, `remainingMs:300000`, `overdue:false`, `extensionMinutes:0`, `spentMinutes:0`, `remainingBudget:30`, `todayKey:'2026-12-20'`, `weekStartKey:'2026-12-14'`, `new Date(deadlineAt).getTime()` равен локальному 21:00; после +10: `deadlineTime:'21:10'`, `remainingMs:900000`, `extensionMinutes:10`, `spentMinutes:10`, `remainingBudget:20` |

- [ ] **Step 3: Запустить тесты и убедиться, что они падают.**

Run: `npm test`
Expected: FAIL — `Cannot find module '../../src/schedule.js'`.

- [ ] **Step 4: Реализовать `src/schedule.js`.**

Требования к алгоритмам:
- `localDateKey` использует локальные `getFullYear/getMonth/getDate` с ведущими нулями; `localWeekStartKey` берёт локальную полночь даты, вычитает `(getDay() + 6) % 7` дней и форматирует `localDateKey`.
- `normalizeState`: если объект невалиден, `version !== 1`, `state.weekStart !== localWeekStartKey(now)`, `addedByDay` не обычный объект, любой ключ не входит в 7 дат от `weekStart`, либо любое значение не целое, `<= 0`, не кратно 5, либо сумма > 30 — вернуть `createEmptyState(now)`. Валидное состояние вернуть тем же объектом.
- `getSchedule` сначала нормализует состояние; `deadline = new Date(y, m, d, SHUTDOWN_HOUR, extension, 0, 0)` для локальной даты `now`; `remainingMs = Math.max(0, deadline.getTime() - now.getTime())`; `overdue = now.getTime() >= deadline.getTime()`.
- `addTime` проверяет `ADD_OPTIONS.includes(minutes)` (без приведения типов), нормализует, проверяет `overdue`, затем `spentMinutes(valid) + minutes > WEEKLY_LIMIT_MINUTES`; возвращает новый объект состояния, не мутируя входной.
- `formatCountdown` округляет вниз `Math.max(0, ms)` до секунд; часы — полное число часов (не по модулю 24).
- `buildSnapshot` вызывает `normalizeState`/`getSchedule`, `deadlineAt = deadline.toISOString()`, `remainingBudget = Math.max(0, 30 - spentMinutes(valid))`.

- [ ] **Step 5: Запустить тесты и убедиться, что всё проходит.**

Run: `npm test`
Expected: PASS, 0 failed.

- [ ] **Step 6: Commit.**

```bash
git add package.json package-lock.json .gitignore src/schedule.js tests/unit/schedule.test.js
git commit -m "add schedule logic and project scaffold"
```

---

### Task 2: Хранилище состояния

**Files:**
- Create: `src/state-store.js`, `tests/unit/state-store.test.js`

**Interfaces:**
- Consumes: `normalizeState`, `addTime` из `src/schedule.js`.
- Produces: `class StateStore` с конструктором `new StateStore({filePath, now = () => new Date(), fsImpl = require('node:fs')})` и методами `load(): State`, `getState(now = this.now()): State`, `addTime(minutes, now = this.now()): AddResult` (результат как у `schedule.addTime`; при ошибке записи бросает исключение, состояние в памяти не меняется).

- [ ] **Step 1: Написать падающие тесты `tests/unit/state-store.test.js`.**

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { StateStore } = require('../../src/state-store.js');
const at = (y, mo, d, h = 0, mi = 0, s = 0, ms = 0) => new Date(y, mo - 1, d, h, mi, s, ms);
function tempStateFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dissonance-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'nested', 'state.json');
}
```

Тесты:
- `load creates and persists empty state`: файла нет → `store.load()` даёт `{version:1, weekStart:'2026-12-14', addedByDay:{}}` для вс 2026-12-20; файл создан, `JSON.parse` совпадает.
- `adds time and persists across instances`: `addTime(10, вс 20:00)` → `ok`; `addTime(5, вс 20:01)` → `ok`; новый `StateStore` с тем же файлом и `now` вс 20:02: `getState()` содержит `spentMinutes=25`; `addTime(10, ...)` → `limit_exceeded`; `addTime(5, ...)` → `ok`, на диске сумма 30.
- `persists extended deadline and clears on next day`: после +10 в вс 20:00 новый store с `now` вс 20:30: `getState()`/`getSchedule` дают дедлайн 21:10; при `getState(пн 2026-12-21 00:00)` состояние сбрасывается (новая неделя) и файл перезаписывается с `addedByDay:{}`.
- `corrupt json and wrong schema reset safely`: записать `'{oops'` → `load()` возвращает пустое состояние и перезаписывает валидный JSON; отдельно записать `{"version":99,"weekStart":"2026-12-14","addedByDay":{"2026-12-20":30}}` → пустое состояние, база 21:00 действует (`getSchedule(store.getState(now), now).deadline` — 21:00).
- `write failure leaves memory and disk unchanged`: `fsImpl = {...fs, renameSync() { throw new Error('disk full'); }}`; после `load()` и `addTime` ожидать исключение (`assert.throws`), затем `store.getState(now)` по-прежнему `spentMinutes=0`, а файл на диске — прежнее пустое состояние.
- `rollover while open normalizes and persists`: store с 30 минутами в вс 23:59; `getState(пн 00:00)` → пустое состояние новой недели, файл перезаписан.

- [ ] **Step 2: Запустить тесты и убедиться, что они падают.**

Run: `node --test tests/unit/state-store.test.js`
Expected: FAIL — `Cannot find module '../../src/state-store.js'`.

- [ ] **Step 3: Реализовать `src/state-store.js`.**

- `load()`: прочитать и распарсить файл (любая ошибка чтения/парсинга → `raw = null`), `normalized = normalizeState(raw, this.now())`, установить `this.state = normalized`, попытаться записать `normalized` (ошибку записи при загрузке проглотить/залогировать, не роняя приложение), вернуть `this.state`.
- `getState(now)`: при отсутствии `this.state` вызвать `load()`; `normalized = normalizeState(this.state, now)`; если это другой объект — записать его и заменить `this.state`; вернуть `this.state`.
- `addTime(minutes, now)`: взять `current = this.getState(now)`, вызвать `schedule.addTime(current, now, minutes)`; если `!result.ok` — вернуть как есть; иначе записать `result.state`, только после успешной записи заменить `this.state`, вернуть результат.
- `_write(state)`: `mkdirSync(dirname, {recursive:true})`; временный файл `${filePath}.${process.pid}.tmp`; `writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')`; `renameSync(tmp, filePath)`; при ошибке попытаться удалить tmp и пробросить ошибку. Использовать только `this.fs`.

- [ ] **Step 4: Запустить тесты.**

Run: `node --test tests/unit/state-store.test.js`
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/state-store.js tests/unit/state-store.test.js
git commit -m "add persistent weekly state store"
```

---

### Task 3: Windows-интеграция

**Files:**
- Create: `src/windows-integration.js`, `tests/unit/windows-integration.test.js`

**Interfaces:**
- Produces: `TASK_NAME='Dissonance Timer Shutdown'`, `SHUTDOWN_ARGS=['/s','/t','0','/f']`, `buildRegisterTaskCommand({executablePath, dueAt, taskName=TASK_NAME}): {file: string, args: string[]}`, `createWindowsIntegration({execFile, app, executablePath, testMode=false, testHooks={}, logger=console}={}) → {rescheduleFallback(dueAt: Date): Promise<void>, enableAutoStart(): boolean, shutdownNow(): Promise<void>}`.

- [ ] **Step 1: Написать падающие тесты `tests/unit/windows-integration.test.js`.**

Фейковый `execFile(file, args, options, callback)`: записывает вызовы и вызывает `callback(null)` (или отложенный callback для теста очереди). Тесты:
- `buildRegisterTaskCommand escapes and pins inputs`: путь `C:\Program Files\Dissonance's Timer\Dissonance Timer.exe`, `dueAt = new Date(2026, 11, 20, 21, 5)`, имя по умолчанию. Ожидать `file === 'powershell.exe'`, в `args` есть `-NoProfile`, `-NonInteractive`, `-ExecutionPolicy`, `Bypass`, `-WindowStyle`, `Hidden`, `-Command`; в скрипте есть `New-ScheduledTaskAction -Execute 'C:\Program Files\Dissonance''s Timer\Dissonance Timer.exe' -Argument '--scheduled-shutdown'`, `New-ScheduledTaskTrigger -Once -At ([datetime]'${dueAt.toISOString()}')`, `-AllowStartIfOnBatteries`, `-DontStopIfGoingOnBatteries`, `-StartWhenAvailable`, `Register-ScheduledTask -TaskName 'Dissonance Timer Shutdown'`, `-Force`, и нет перевода строк/неэкранированных вставок.
- `rescheduleFallback calls PowerShell hidden and serializes calls in order`: два вызова `rescheduleFallback(t1)` и `rescheduleFallback(t2)` с отложенными callback; до завершения первого `execFile` вызван один раз; после callback первого вызывается второй с ISO `t2`; оба вызова с `{windowsHide:true}` (не `shell:true`); промисы резолвятся.
- `scheduler errors are logged and do not reject`: callback с ошибкой → промис резолвится, `logger.warn` вызван; синхронный бросок `execFile` также не приводит к reject.
- `shutdownNow runs shutdown.exe with forced immediate args`: fake app/testMode false, ожидать `file` с окончанием `System32\shutdown.exe` (через `SystemRoot`), `args` глубоко равны `['/s','/t','0','/f']`, `options.windowsHide === true`, нет `/a`; ошибка callback логируется, промис резолвится; в `testMode:true` реальный `execFile` не вызывается, вызывается `testHooks.onShutdown`.
- `enableAutoStart only for packaged non-test app`: `app = {isPackaged:true, setLoginItemSettings: spy}` → возвращает `true`, вызов ровно один с `{openAtLogin:true, path:'C:\\Apps\\Dissonance Timer.exe', args:['--hidden']}`; при `isPackaged:false` или `testMode:true` возвращает `false` и не вызывает spy.

- [ ] **Step 2: Запустить тесты и убедиться, что они падают.**

Run: `node --test tests/unit/windows-integration.test.js`
Expected: FAIL — модуль не найден.

- [ ] **Step 3: Реализовать `src/windows-integration.js`.**

- `psQuote(value)`: `'` + `String(value).replace(/'/g, "''")` + `'`.
- `buildRegisterTaskCommand`: ISO через `new Date(dueAt).toISOString()`; скрипт одной строкой: `$ErrorActionPreference = 'Stop'`; `$action = New-ScheduledTaskAction -Execute <psQuote(exe)> -Argument '--scheduled-shutdown'`; `$trigger = New-ScheduledTaskTrigger -Once -At ([datetime]<psQuote(iso)>)`; `$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew`; `Register-ScheduledTask -TaskName <psQuote(taskName)> -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null`. Вернуть `{file:'powershell.exe', args:['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-Command', script]}`.
- `createWindowsIntegration`: `execFileImpl = execFile || require('node:child_process').execFile`; `rescheduleFallback` добавляет задачу в `queue` (начальное значение `Promise.resolve()`), внутри вызывает `execFileImpl(command.file, command.args, {windowsHide:true}, cb)` в `try/catch`, по ошибке `logger.warn(...)`, в любом случае резолвит; возвращает `queue`. Так более поздний вызов всегда регистрируется после раннего.
- `enableAutoStart`: вернуть `false`, если `testMode || !app || !app.isPackaged`; иначе `app.setLoginItemSettings({openAtLogin:true, path: executablePath, args:['--hidden']})` и вернуть `true`.
- `shutdownNow`: если `testMode` — вызвать `testHooks.onShutdown?.()` и вернуть `Promise.resolve()`; иначе `const shutdownExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'shutdown.exe')`; вызвать `execFileImpl(shutdownExe, SHUTDOWN_ARGS, {windowsHide:true}, cb)` в `try/catch`, ошибку логировать `logger.error`, промис всегда резолвить.

- [ ] **Step 4: Запустить тесты.**

Run: `node --test tests/unit/windows-integration.test.js`
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/windows-integration.js tests/unit/windows-integration.test.js
git commit -m "add windows shutdown and scheduled task integration"
```

---

### Task 4: Контроллер таймера

**Files:**
- Create: `src/timer-controller.js`, `tests/unit/timer-controller.test.js`

**Interfaces:**
- Consumes: `StateStore`, `buildSnapshot`, `formatCountdown`.
- Produces: `createTimerController({store, integration, now = () => new Date(), onSnapshot = () => {}}) → {initialize(): Snapshot, tick(): Snapshot, addTime(minutes): {ok:true, snapshot: Snapshot} | {ok:false, reason: string}, getSnapshot(): Snapshot}`.

- [ ] **Step 1: Написать падающие тесты `tests/unit/timer-controller.test.js`.**

Обвязка: реальный `StateStore` во временной папке; изменяемое время `let current = at(...); const now = () => current;`; заглушка интеграции:
```js
const calls = { reschedules: [], shutdowns: 0 };
const integration = {
  rescheduleFallback(dueAt) { calls.reschedules.push(dueAt.getTime()); return Promise.resolve(); },
  shutdownNow() { calls.shutdowns += 1; return Promise.resolve(); },
};
```
Тесты:
- `initialize schedules fallback at today's deadline and emits snapshot`: 20:55 → `reschedules` = `[21:00 local ms]`, `onSnapshot` вызван с `deadlineTime:'21:00'`, `remainingMs:300000`, `shutdowns=0`; повторный `tick()` при том же времени не добавляет перепланирований (`reschedules` длиной 1).
- `shutdown fires once at exact deadline`: initialize в 20:59:58; `tick()` в 20:59:59.999 → `shutdowns=0`; в 21:00:00.000 → `shutdowns=1`, снимок `overdue:true`, `remainingMs:0`; последующие `tick()` в 21:00:00.250 и 21:01 → `shutdowns` остаётся 1, `reschedules` не растёт.
- `+10 reschedules fallback and moves shutdown`: в 20:55 `addTime(10)` → `{ok:true, snapshot}` с `deadlineTime:'21:10'`, `remainingMs:900000`, `remainingBudget:20`; `reschedules` = `[21:00, 21:10]`; `tick()` в 21:00 → `shutdowns=0`; в 21:10:00.000 → `shutdowns=1`; `reschedules` по-прежнему длиной 2.
- `startup after deadline shuts down immediately`: initialize в 21:30 с пустым состоянием → `shutdowns=1`, снимок `overdue:true`, следующие тики не увеличивают счётчик.
- `add after deadline is rejected without reschedule`: initialize в 20:59:59, затем время 21:00:00, `addTime(5)` → `{ok:false, reason:'deadline_passed'}`, `reschedules` длиной 1, `shutdowns=0` (add сам тик не вызывает), последующий `tick()` → `shutdowns=1`.
- `save failure returns save_failed without reschedule or emission`: `store = { getState: () => emptyState, addTime: () => { throw new Error('disk full'); } }`; после `initialize()` очистить массив снимков; `addTime(5)` → `{ok:false, reason:'save_failed'}`; `reschedules` не изменился, новых снимков нет.
- `integration failures do not break timer`: `rescheduleFallback` возвращает отклонённый промис, `shutdownNow` бросает синхронно → `initialize()` и `tick()` в дедлайн не бросают, `addTime` возвращает `ok`.
- `new day after midnight does not shut down immediately`: новый контроллер, initialize в пн 2026-12-21 00:05 (пустое состояние) → `shutdowns=0`, снимок `deadlineTime:'21:00'`, `weekStartKey:'2026-12-21'`, `remainingBudget:30`, `remainingMs` до 21:00.
- `re-arms fallback when day changes while running`: initialize в вс 2026-12-20 20:50 (пустое состояние) → `reschedules=[вс 21:00]`; затем `current = пн 2026-12-21 09:00:00`; `tick()` → `shutdowns=0`, `reschedules=[вс 21:00, пн 21:00]`; ещё один `tick()` в 09:00:01 не добавляет перепланирований. (Сон через несколько суток не оставляет резервную задачу на прошлом дедлайне.)
- `retries once on next day's deadline if still alive`: initialize в вс 2026-12-20 20:59:59; `current = вс 21:00:00`; `tick()` → `shutdowns=1`; `current = пн 2026-12-21 20:59:59`; `tick()` → `shutdowns=1`, `reschedules` содержит пн 21:00; `current = пн 21:00:00`; `tick()` → `shutdowns=2`; ещё один `tick()` в пн 21:00:01 → `shutdowns=2`.
- `week rollover in running controller`: store с 30 минутами в вс 2026-12-20 (инициализация в 20:00: дедлайн 21:30, `reschedules=[вс 21:30]`); затем `current = пн 2026-12-21 00:00:00`; `tick()` → снимок `spentMinutes:0`, `remainingBudget:30`, `deadlineTime:'21:00'`, `overdue:false`, `shutdowns=0`, `reschedules=[вс 21:30, пн 21:00]`; в `onSnapshot` пришёл новый снимок.
- `emits only when displayed state changes`: initialize в 20:50:00 → 1 снимок; `tick()` при том же времени → всё ещё 1; `current += 1000ms`; `tick()` → 2; `addTime(5)` → 3 (сразу, без ожидания тика).
- `getSnapshot reflects current time without emitting`: после initialize сдвинуть время на 10 секунд, `getSnapshot().remainingMs` на 10000 меньше, число снимков не изменилось.

- [ ] **Step 2: Запустить тесты и убедиться, что они падают.**

Run: `node --test tests/unit/timer-controller.test.js`
Expected: FAIL — модуль не найден.

- [ ] **Step 3: Реализовать `src/timer-controller.js`.**

- Внутри `createTimerController`: `const attemptedDeadlines = new Set(); let scheduledDeadlineMs = null; let lastSignature = null;`.
- `emit(snapshot, force = false)`: сигнатура = `[snapshot.deadlineAt, snapshot.overdue, snapshot.extensionMinutes, snapshot.spentMinutes, snapshot.remainingBudget, ...Object.values(formatCountdown(snapshot.remainingMs))].join('|')`; если `force || signature !== lastSignature`, записать сигнатуру и вызвать `onSnapshot(snapshot)`; вернуть `snapshot`.
- `currentSnapshot(t)`: `buildSnapshot(store.getState(t), t)`.
- `scheduleFallback(deadline)`: `const ms = deadline.getTime(); if (scheduledDeadlineMs === ms) return; scheduledDeadlineMs = ms; try { Promise.resolve(integration.rescheduleFallback(new Date(ms))).catch(() => {}); } catch (_) {}`. Именно сравнение с `scheduledDeadlineMs` не даёт перепланировать задачу на каждом тике и заставляет перепланировать её при смене дедлайна (добавление минут или новые сутки).
- `tick()`: `const t = now(); const snapshot = currentSnapshot(t); scheduleFallback(new Date(snapshot.deadlineAt)); if (snapshot.overdue && !attemptedDeadlines.has(snapshot.deadlineAt)) { attemptedDeadlines.add(snapshot.deadlineAt); try { Promise.resolve(integration.shutdownNow()).catch(() => {}); } catch (_) {} } return emit(snapshot);`. Попытка выключения делается не более одного раза для каждого значения `deadlineAt`; в новые сутки это новый дедлайн, поэтому при всё ещё работающем приложении будет новая попытка в 21:00.
- `initialize()`: `const t = now(); const snapshot = currentSnapshot(t); scheduleFallback(new Date(snapshot.deadlineAt)); return tick();`. Важно: `tick()` берёт `now()` заново; при управляемых часах в тестах время не меняется между вызовами, а `scheduleFallback` видит тот же `scheduledDeadlineMs` и не дублирует регистрацию.
- `addTime(minutes)`: `const t = now(); let result; try { result = store.addTime(minutes, t); } catch (_) { return {ok:false, reason:'save_failed'}; } if (!result.ok) return result; scheduleFallback(new Date(result.schedule.deadline)); const snapshot = emit(buildSnapshot(result.state, t)); return {ok:true, snapshot};`.
- `getSnapshot()`: `const t = now(); return currentSnapshot(t);`.
- Вернуть `{initialize, tick, addTime, getSnapshot}`. Никаких методов остановки/сброса/паузы.

- [ ] **Step 4: Запустить тесты.**

Run: `node --test tests/unit/timer-controller.test.js`
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/timer-controller.js tests/unit/timer-controller.test.js
git commit -m "add timer controller orchestration"
```

---

### Task 5: Рабочее приложение — интерфейс, Electron-оболочка, трей и E2E

**Files:**
- Create: `src/tray-menu.js`, `tests/unit/tray-menu.test.js`
- Create: `src/main.js`, `src/preload.js`
- Create: `src/renderer/index.html`, `src/renderer/style.css`, `src/renderer/renderer.js`, `src/renderer/assets/logo.svg`, `src/renderer/assets/fonts/*`
- Create: `build/icon.svg`, `scripts/generate-icons.mjs`, `scripts/copy-fonts.mjs`, `scripts/capture-ui.mjs`; сгенерировать `build/icon.png`, `build/icon.ico`, `src/assets/icon.png`, `src/assets/icon.ico`, `src/assets/tray.png`
- Create: `tests/helpers/app-harness.mjs`, `tests/e2e/app.test.mjs`

**Interfaces:**
- `tray-menu.js`: `buildTrayTooltip(snapshot): string`; `buildTrayMenuTemplate(snapshot, {onOpen, onAdd}): Electron.MenuItemConstructorOptions[]`.
- `window.dissonance` (preload): `getSnapshot(): Promise<Snapshot>`, `addTime(minutes): Promise<{ok:true, snapshot}|{ok:false, reason}>`, `onSnapshot(cb): () => void` (возвращает отписку), `hideWindow(): void`, `test.getTelemetry(): Promise<{shutdownCount:number}>` (main отвечает только в тестовом режиме, иначе reject).
- `main.js`: запускает приложение; экспортируемых функций не требует.

- [ ] **Step 1: Написать падающие тесты `tests/unit/tray-menu.test.js`.**

- `buildTrayTooltip`: снимок с `remainingMs` 2 ч 14 мин 5 с, `overdue:false` → `'Dissonance Timer · до выключения 02:14:05'`; `overdue:true` → `'Dissonance Timer · выключение…'`.
- `buildTrayMenuTemplate labels contain no exit/stop/cancel`: для снимка с `remainingBudget:30`, `overdue:false` вернуть пункты; не-разделители по порядку: `[{label:'До выключения: 02:14:05', enabled:false}, {label:'Открыть Dissonance Timer', enabled:true}, {label:'+5 минут', enabled:true}, {label:'+10 минут', enabled:true}]`; для `overdue:true` первый label `'Выключение…'`, оба добавления disabled; склеенные label не совпадают с `/выход|закрыть|quit|exit|стоп|останов|пауза|отмен/i`.
- `enabled states follow budget`: `remainingBudget=5` → `+5 минут` enabled, `+10 минут` disabled; `0` → оба disabled; 25 → `+5` enabled, `+10` disabled; `overdue:true` при 30 → оба disabled.
- `callbacks work`: `onOpen` вызывается кликом пункта «Открыть Dissonance Timer»; `onAdd` вызывается с `5` и `10`; disabled-пункты не имеют рабочего click или его вызов безопасен (проверять только enabled).

- [ ] **Step 2: Запустить тест и убедиться, что он падает.** `node --test tests/unit/tray-menu.test.js` → FAIL (модуль не найден).

- [ ] **Step 3: Реализовать `src/tray-menu.js` и добиться PASS.**

`buildTrayTooltip` использует `formatCountdown`: при `overdue` — `'Dissonance Timer · выключение…'`, иначе `'Dissonance Timer · до выключения HH:MM:SS'` (для `remainingMs` форматирует как `HH:MM:SS`; при необходимости `formatClockTime`-подобная склейка). `buildTrayMenuTemplate`: статус `'До выключения: HH:MM:SS'` (disabled) или `'Выключение…'` (disabled), разделитель, «Открыть Dissonance Timer» (`click: onOpen`), разделитель, «+5 минут» и «+10 минут» с `enabled: !overdue && remainingBudget >= minutes`, `click: () => onAdd(minutes)`. Никаких других пунктов. Run: `node --test tests/unit/tray-menu.test.js` → PASS.

- [ ] **Step 4: Создать ресурсы: логотип, иконки, шрифты.**

- `build/icon.svg` 256×256: тёмный скруглённый квадрат (градиент `#25262c → #151619`, рамка `#3a3b42`, радиус 56), тонкая красная линия сверху, красная стилизованная `D` (градиент `#ff6a5e → #e4322b`) по центру. `src/renderer/assets/logo.svg` 24×24: только красная `D` без подложки.
- `scripts/generate-icons.mjs`: `sharp` растеризует `build/icon.svg` в PNG 256 (и промежуточные 256/128/64/48/32/16 для ico), `png-to-ico` собирает `build/icon.ico`, копии — в `src/assets/icon.ico`, `src/assets/icon.png`; `src/assets/tray.png` — 32×32 из той же иконки.
- `scripts/copy-fonts.mjs`: скопировать из `node_modules/@fontsource/montserrat/files/` файлы `montserrat-{cyrillic,latin}-{300,400,500,600,700}-normal.woff2` в `src/renderer/assets/fonts/` и сгенерировать `fonts.css` с `@font-face` для каждого файла (family `Montserrat`, weight, `font-display: block`, корректный `unicode-range` cyrillic/latin; URL относительные `./fonts/<file>` если файл в `assets/`, либо `./<file>` если `fonts.css` лежит в `fonts/` — выбрать одну схему и зафиксировать).
- Запустить `npm run assets`; проверить существование `build/icon.ico`, `src/assets/tray.png`, 10 woff2 и `fonts.css`.

- [ ] **Step 5: Реализовать интерфейс (`src/renderer/index.html`, `style.css`, `renderer.js`).**

Требования (детали визуала — в разделе 4 спецификации):
- `index.html`: CSP `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`; `<title>Dissonance Timer</title>`; ссылки на `style.css` и `fonts.css`/встроенный `@import` без inline-стилей; `renderer.js` с `defer`. Разметка: `#app` → `.titlebar` (логотип `img`, `.brand-name` «Dissonance Timer», `.top-actions` с кнопками `#open-schedule`, `#open-rules`, `#hide-window` и inline SVG без inline-стилей), `main.timer` с `#time-grid` (три `.unit`: `#hours`, `#minutes`, `#seconds` и подписи `ЧАСЫ`, `МИНУТЫ`, `СЕКУНДЫ`; два `.colon` с `:`; `aria-live="off"`), `footer.footer` (`#shutdown-when`, `#budget`, `#add-5`, `#add-10`), `section#info-popover.popover[role=dialog][hidden][tabindex=-1]` (`#info-title`, `#info-list`, `#info-version`). Иконка Play/треугольник и точки-индикаторы отсутствуют. Кнопки — `type="button"`.
- `style.css`: палитра и размеры из спецификации (фон `#1b1c20`, footer `#1c1d21`, линии `#2a2b31`, акцент `#ff453a`, текст `#f2f2f4`, приглушённый `#7b7c84`); `html, body { width:100%; height:100%; margin:0; background:transparent; overflow:hidden; user-select:none; }`; `#app` 528×272, `border-radius:12px`, рамка, тень, `overflow:hidden`, flex-колонка; верхняя панель 48px c `-webkit-app-region: drag` и `.top-actions { -webkit-app-region: no-drag; }`; сетка отсчёта `grid-template-columns: 114px 20px 114px 20px 114px`, цифры 58px weight 300, табличные, двоеточия красные 56px, подписи 10px weight 500 с `letter-spacing:.15em`; footer 68px flex space-between; кнопки добавления 84×34, `border-radius:9px`, `#26272c`, hover `#2f3036`, active сдвиг на 1px, disabled `opacity:.36; cursor:not-allowed`; видимый `:focus-visible`; поповер `position:absolute; top:42px; right:12px; left:62px; z-index:20` с тёмной карточкой, заголовком, списком с красными маркерами, `.popover-version`; `@media (prefers-reduced-motion: reduce)` отключает transitions/animations. Текст в первой строке футера не переносится.
- `renderer.js`: IIFE, `'use strict'`, без `innerHTML` для данных. Константы `ADD_OPTIONS=[5,10]`, тексты поповеров `schedule` («Расписание») и `rules` («Правила», version `'Dissonance Timer 1.0.0'`) строго по разделу 4 спецификации (4 пункта каждый, версия только у `rules`).
  - `render(snapshot)`: обновляет `#hours/#minutes/#seconds` из `formatCountdown`-эквивалента (`Math.floor(Math.max(0, remainingMs)/1000)`), `aria-label` блока отсчёта; `#shutdown-when` = `snapshot.overdue ? 'выключение…' : 'сегодня в ' + snapshot.deadlineTime`; `#budget` = `remainingBudget === 0 ? 'лимит исчерпан · сброс в пн' : 'осталось ' + remainingBudget + ' из 30 мин'`, с классами `is-limit` и временным `is-error`; для каждой кнопки `disabled = pending.has(minutes) || snapshot.overdue || snapshot.remainingBudget < minutes`; `title`/`aria-label` по причинам: «Время выключения наступило», «Недельный лимит 30 минут исчерпан. Сброс в понедельник в 00:00», «Осталось N мин до конца недели», «Добавить N минут к сегодняшнему выключению»; при `pending` — «Добавляем время…».
  - `handleAdd(minutes)`: игнорировать, если `pending.has(minutes)` или `!canAdd(current, minutes)`; добавить в `pending`, отрисовать; `await api.addTime(minutes)`; при `{ok:true}` удалить из `pending` и отрисовать `result.snapshot`; при ошибке удалить из `pending`, получить свежий снимок через `api.getSnapshot()`, отрисовать его; если `reason === 'save_failed'` или исключение — временно (2.5 с) показать в `#budget` красный текст `'не удалось сохранить'`, затем вернуть обычный текст. На время ошибки не блокировать таймер.
  - Поповеры: `openPopover(name)` переключает/открывает, заполняет `textContent`, ставит `aria-expanded` и `aria-controls`, снимает `hidden`, фокусирует поповер; `closePopover(returnFocus)` скрывает и при необходимости возвращает фокус на иконку; `pointerdown` вне `.popover` и вне `.top-actions` закрывает без возврата фокуса; `Escape` закрывает с возвратом фокуса. Иконки имеют `aria-expanded="false"`, `aria-controls="info-popover"`.
  - Инициализация: подписка `api.onSnapshot(render)`, первичный `await api.getSnapshot()` → `render`; обработчики кнопок (`openPopover('schedule'|'rules')`, `handleAdd(5|10)`, `api.hideWindow()`); запрет `contextmenu` и `dragstart` в окне.
- Проверить статически: в `index.html`/`renderer.js` нет `▷`, `play`, `pause`, `stop`, `cancel`, `reset`, `quit`, `exit` как пользовательских элементов/пунктов; нет слова `Nori`.

- [ ] **Step 6: Реализовать `src/preload.js` и `src/main.js`.**

`preload.js`:
- `contextBridge.exposeInMainWorld('dissonance', {getSnapshot, addTime, onSnapshot, hideWindow, test:{getTelemetry}})`; `onSnapshot` регистрирует `ipcRenderer.on('timer:snapshot', listener)` и возвращает функцию отписки; всё через `ipcRenderer.invoke/send/on`, без утечки `ipcRenderer`/`require`.

`main.js` (порядок важен):
- Константы режимов: `isScheduledRun = process.argv.includes('--scheduled-shutdown')`, `startHidden = process.argv.includes('--hidden')`, `testMode = process.env.NORI_TEST_MODE === '1'`. Если `testMode && process.env.NORI_TEST_USER_DATA` — `app.setPath('userData', ...)` до `whenReady` и до `requestSingleInstanceLock`. `app.setAppUserModelId('com.dissonance.timer')` (или имя из package).
- Часы: реальные `() => new Date()`; в тестовом режиме `baseNow = Date.parse(process.env.NORI_TEST_NOW)` (при `NaN` — `Date.now()`), `frozen = process.env.NORI_TEST_FROZEN === '1'`, `startedAt = Date.now()`; `() => new Date(frozen ? baseNow : baseNow + (Date.now() - startedAt))`.
- Телеметрия: `const testTelemetry = { shutdownCount: 0 }`; `integration = createWindowsIntegration({app, executablePath: process.execPath, testMode, testHooks: {onShutdown: () => { testTelemetry.shutdownCount += 1; }}, logger: console})`. В тестовом режиме `createWindowsIntegration` уже не трогает Планировщик/автозапуск/реальный shutdown.
- **Головной режим `--scheduled-shutdown`**: не запрашивать single-instance, не создавать окно/трей/автозапуск. После `app.whenReady()`: `store = new StateStore({filePath: path.join(app.getPath('userData'), 'state.json'), now: clock})`; `snapshotNow = buildSnapshot(store.getState(clock()), clock())`; если `snapshotNow.overdue` — `integration.shutdownNow()`; затем `app.exit(0)` (в тестовом режиме тоже выйти, ничего не выключая). Если `!overdue` — просто `app.exit(0)`.
- **Обычный/`--hidden` режим**: `if (!app.requestSingleInstanceLock()) { app.quit(); } else { app.on('second-instance', () => showWindow()); app.whenReady().then(startPrimary); }`.
- `startPrimary`: `store = new StateStore(...)`; `createWindow()`; `setupIpc()`; `createTray()`; `controller = createTimerController({store, integration, now: clock, onSnapshot: handleSnapshot})`; `integration.enableAutoStart()` (без await, ошибки не критичны); `controller.initialize()`; `setInterval(() => controller.tick(), 250)` (интервал не останавливается); `powerMonitor.on('resume', () => controller.tick())`; `powerMonitor.on('unlock-screen', () => controller.tick())`; `app.on('before-quit', () => { isQuitting = true; })`.
- `createWindow`: параметры из спецификации (`width:528, height:272, frame:false, transparent:true, backgroundColor:'#00000000', resizable:false, maximizable:false, fullscreenable:false, show:false, title:'Dissonance Timer', icon: path.join(__dirname,'assets','icon.ico')`), `webPreferences: {preload, contextIsolation:true, nodeIntegration:false, sandbox:true, spellcheck:false, devTools: testMode}`. `loadFile(path.join(__dirname,'renderer','index.html'))`; `removeMenu()`; `ready-to-show`: если `!startHidden` — `show()`; `close`: если `!isQuitting` — `event.preventDefault(); mainWindow.hide();`; `session-end`: `isQuitting = true`; `setWindowOpenHandler(() => ({action:'deny'}))`; `will-navigate` — `preventDefault()` для любого URL, отличного от загруженного файла; `before-input-event` — в не-тестовом режиме блокировать F5, Ctrl+R, Ctrl+Shift+R, F12, Ctrl+Shift+I/J/C. `showWindow()`: `restore()` при свёрнутости, `show()`, `focus()`.
- `createTray`: `new Tray(path.join(__dirname,'assets','tray.png'))`, `setToolTip(buildTrayTooltip(snapshot))`, `tray.on('click', showWindow)`, `tray.on('double-click', showWindow)`; контекстное меню из `Menu.buildFromTemplate(buildTrayMenuTemplate(snapshot, {onOpen: showWindow, onAdd: (minutes) => performAddTime(minutes)}))`; в тестовом режиме `tray` создаётся, но не ломает тесты. Если создание трея невозможно — не ронять таймер (логировать).
- `handleSnapshot(snapshot)`: отправить `mainWindow.webContents.send('timer:snapshot', snapshot)` (если окно есть и не уничтожено), обновить `tray.setToolTip(buildTrayTooltip(snapshot))`; пересобрать меню трея, если изменился ключ `[deadlineAt, overdue, extensionMinutes, spentMinutes, remainingBudget, минуты до выключения].join('|')` (не чаще раза в минуту/при изменении состояния); в тестовом режиме безопасно.
- `performAddTime(minutes)`: если `minutes !== 5 && minutes !== 10` → `{ok:false, reason:'invalid_step'}`; иначе `controller.addTime(minutes)`.
- `setupIpc`: `ipcMain.handle('timer:get-snapshot', () => controller.getSnapshot())`; `ipcMain.handle('timer:add-time', (_event, minutes) => performAddTime(minutes))`; `ipcMain.on('window:hide', () => { if (mainWindow) mainWindow.hide(); })`; `ipcMain.handle('test:get-telemetry', () => { if (!testMode) throw new Error('Not available'); return {...testTelemetry}; })`. Регистрировать обработчики до `controller.initialize()`.
- Порядок при `startPrimary` выбрать так, чтобы ранние снимки не терялись: `controller` создаётся до `createTray`, `initialize()` вызывается после подписки окна на `did-finish-load`/готовности; рендерер всё равно запрашивает `getSnapshot` при загрузке. Допустимо создать окно и трей, затем контроллер и сразу `initialize()`.
- В `--scheduled-shutdown` не использовать `createTimerController`/`setInterval`; проверка дедлайна одноразовая.

- [ ] **Step 7: Написать harness и E2E-тесты `tests/helpers/app-harness.mjs`, `tests/e2e/app.test.mjs`.**

Harness:
- `electronPath = createRequire(import.meta.url)('electron')`; `ROOT` — корень проекта; `launchApp({now='2026-12-20T20:55:00', frozen=true, userDataDir=makeUserDataDir(), args=[], env={}} = {})`: `electron.launch({executablePath: electronPath, args: [ROOT, ...args], cwd: ROOT, env: {...process.env, NORI_TEST_MODE:'1', NORI_TEST_NOW: now, NORI_TEST_FROZEN: frozen ? '1' : '0', NORI_TEST_USER_DATA: userDataDir, ...env}})`, дождаться `firstWindow()`, `domcontentloaded`, `waitForFunction(() => Boolean(window.dissonance))`; вернуть `{app, page, userDataDir}`.
- `closeApp(app, userDataDir)`: `await app.close()`, удалить временную папку (игнорировать ошибки); `waitFor(predicate, timeout=5000)` — опрос с шагом 50 мс.

E2E-тесты (каждый сам запускает и закрывает приложение; времена локальные без смещения; для детерминизма `frozen:true`):
1. `initial UI has only expected controls`: now `2026-12-20T20:55:00` → заголовок страницы `Dissonance Timer`, `.brand-name` = `Dissonance Timer`; `#hours='00'`, `#minutes='05'`, `#seconds='00'`; подписи `.label` = `['ЧАСЫ','МИНУТЫ','СЕКУНДЫ']`; два `.colon` с `':'`; `#shutdown-when='сегодня в 21:00'`; `#budget='осталось 30 из 30 мин'`; обе кнопки enabled; `page.locator('button').count() === 5`, id кнопок ровно `['open-schedule','open-rules','hide-window','add-5','add-10']`; в тексте `document.body.innerText` нет `▷`, `Nori`, а также слов `стоп`, `пауза`, `отмен`, `останов`, `выход`, `запустить` (регистронезависимо); элементов `.play`, `.budget-dots` нет.
2. `additions and weekly limit`: now `2026-12-20T20:55:00`; клик `#add-5` → `00:10:00`, «сегодня в 21:05», «осталось 25 из 30 мин», обе enabled; `#add-10` → `00:20:00`, 21:15, «осталось 15 из 30 мин»; `#add-10` → `00:30:00`, 21:25, «осталось 5 из 30 мин», `#add-5` enabled, `#add-10` disabled; `#add-5` → `00:35:00`, 21:30, `#budget='лимит исчерпан · сброс в пн'`, обе disabled; `state.json` содержит `weekStart:'2026-12-14'`, `addedByDay['2026-12-20']===30`. Проверить `await page.evaluate(() => window.dissonance.addTime(15))` → `{ok:false, reason:'invalid_step'}`, UI не изменился.
3. `persistence across restart`: now `2026-12-20T20:50:00`, temp dir; +10 и +5 → закрыть; новый запуск с тем же `userDataDir` и now `2026-12-20T21:00:00` → `00:15:00`, «сегодня в 21:15», «осталось 15 из 30 мин», обе enabled; state на диске `addedByDay['2026-12-20']===15`. Закрыть, удалить папку.
4. `Monday resets week`: записать в `userDataDir/state.json` (папку создать) `{version:1, weekStart:'2026-12-14', addedByDay:{'2026-12-20':30}}`; запуск now `2026-12-21T00:00:00` → `21:00:00`, 21:00, «осталось 30 из 30 мин», обе enabled; файл перезаписан с `weekStart:'2026-12-21'`, `addedByDay:{}`.
5. `after deadline shows zero, disables adding and records one shutdown`: now `2026-12-20T21:05:00`, пустое состояние → `#hours/#minutes/#seconds` = `00/00/00`, `#shutdown-when='выключение…'`, обе кнопки disabled, `#budget='осталось 30 из 30 мин'`; `await waitFor(async () => (await page.evaluate(() => window.dissonance.test.getTelemetry())).shutdownCount === 1)`; подождать 700 мс и убедиться, что счётчик всё ещё 1. (Окно остаётся живым, потому что тестовый режим.)
6. `deadline triggers once with running clock`: now `2026-12-20T20:59:57`, `frozen:false`; дождаться `shutdownCount === 1` (таймаут 8 с); проверить `00/00/00`, `#shutdown-when='выключение…'`, обе кнопки disabled; через 700 мс счётчик всё ещё 1.
7. `adding time postpones actual deadline`: now `2026-12-20T20:59:50`, `frozen:false`; сразу клик `#add-5` (успеть до 21:00; если кнопка уже disabled — тест должен упасть); проверить, что `#shutdown-when='сегодня в 21:05'`; подождать 12000 мс (гарантированный переход через 21:00) → `shutdownCount === 0`, после тика снимок `overdue:false`, `#add-5` enabled, `#minutes` = `'04'` или `'05'`.
8. `info popovers`: now `2026-12-20T20:55:00`; клик `#open-schedule` → `#info-popover` видим, `#info-title='Расписание'`, 4 `li`, `#info-version` скрыт, `aria-expanded` schedule=`true`, `document.activeElement.id='info-popover'`; клик `#open-rules` → заголовок «Правила», 4 `li`, версия видима с текстом `Dissonance Timer 1.0.0`, schedule expanded `false`, rules `true`; `Escape` → поповер скрыт, `document.activeElement.id='open-rules'`; снова открыть `#open-schedule`, `page.mouse.click(30, 100)` (вне поповера) → скрыт; отсчёт не изменился (`00:05:00`).
9. `hide to tray keeps app alive and can be shown again`: now frozen; `app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].isVisible())` → `true`; клик `#hide-window`; `waitFor` `isVisible() === false`; `BrowserWindow.getAllWindows().length === 1`; вызвать `await app.evaluate(({app}) => { app.emit('second-instance'); })`; `waitFor` `isVisible() === true`.
10. `screenshot capture`: вне E2E-тестов, скрипт `scripts/capture-ui.mjs` (или отдельный запуск harness) делает снимки `artifacts/ui-initial.png`, `artifacts/ui-added.png`, `artifacts/ui-limit.png` в 528×272 (`omitBackground:true`) и копирует лучший в `docs/ui-preview.png`; визуально проверить читаемость, отсутствие обрезаний, соответствие спецификации.

- [ ] **Step 8: Запустить модульные и E2E-тесты, добиться зелёного результата.**

Run: `npm test` → PASS all.
Run: `npm run test:e2e` → PASS; при падениях исправлять код, а не ослаблять утверждения. Проверить, что во время E2E не создаётся задача `Dissonance Timer Shutdown` в реальном Планировщике (`Get-ScheduledTask -TaskName 'Dissonance Timer Shutdown' -ErrorAction SilentlyContinue` пусто) и не изменяются ключи автозапуска.

- [ ] **Step 9: Commit.**

```bash
git add src build src/assets src/renderer tests scripts package.json package-lock.json docs/ui-preview.png
git commit -m "add Dissonance Timer UI, Electron shell and end-to-end tests"
```

---

### Task 6: Упаковка, README и финальная проверка

**Files:**
- Modify: `package.json` (секция `build`)
- Create: `README.md`
- Create: `release/Dissonance-Timer-Setup-1.0.0.exe`, `release/win-unpacked/...` (артефакты сборки)

**Interfaces:**
- Потребляет готовое приложение из Task 5; новых экспортов нет.

- [ ] **Step 1: Добавить конфигурацию `electron-builder` в `package.json`.**

```json
"build": {
  "appId": "com.dissonance.timer",
  "productName": "Dissonance Timer",
  "copyright": "Copyright © 2026 Dissonance Timer",
  "directories": { "output": "release", "buildResources": "build" },
  "files": ["src/**/*", "package.json"],
  "asar": true,
  "win": { "target": [{ "target": "nsis", "arch": ["x64"] }], "icon": "build/icon.ico" },
  "nsis": {
    "oneClick": false,
    "perMachine": false,
    "allowToChangeInstallationDirectory": true,
    "createDesktopShortcut": true,
    "createStartMenuShortcut": true,
    "shortcutName": "Dissonance Timer",
    "runAfterFinish": true,
    "uninstallDisplayName": "Dissonance Timer",
    "artifactName": "Dissonance-Timer-Setup-${version}.${ext}"
  }
}
```

- [ ] **Step 2: Собрать установщик.**

Run: `npm run dist`
Expected: сборка завершается успешно; существуют `release/Dissonance-Timer-Setup-1.0.0.exe` (размер порядка 80–120 МБ) и `release/win-unpacked/Dissonance Timer.exe`. Если загрузка winCodeSign/NSIS или сборка падает из-за окружения — устранить причину (кэш electron-builder, права на symlink и т.п.), не отключая тесты и не подменяя целевой формат.

- [ ] **Step 3: Проверить упакованную сборку без реального выключения.**

- Убедиться, что `release/win-unpacked/resources/app.asar` содержит `src/main.js`, `src/renderer/index.html`, шрифты и `src/assets/tray.png` (например, `npx asar list ...` или `electron` API), и что в `release/win-unpacked` нет тестов/`node_modules` разработки.
- Запустить `release/win-unpacked/Dissonance Timer.exe --hidden` с `NORI_TEST_MODE=1`, `NORI_TEST_NOW=2026-12-20T20:55:00`, `NORI_TEST_FROZEN=1`, `NORI_TEST_USER_DATA=<временная папка>`; убедиться, что процесс живёт (не падает) и в `<временная папка>/state.json` появилось состояние; завершить процесс штатно через `taskkill` (это проверка, не пользовательская функция). Если Playwright может подключиться к упакованному exe — прогнать короткий smoke-сценарий (окно, заголовок, 5 кнопок) и закрыть.
- Проверить, что реальная задача `Dissonance Timer Shutdown` и запись автозапуска `Dissonance Timer` после тестового запуска отсутствуют/не изменены.
- Проверить размеры/подписи установщика через `Get-Item`; запуск установщика в автоматическом режиме допустим только с последующим удалением, но не обязателен. Если запускался — убедиться, что приложение установилось в per-user папку, ярлыки созданы, а после удаления следов не осталось (кроме пользовательских данных, если приложение запускалось вне тестового режима).

- [ ] **Step 4: Написать `README.md` (на русском).**

Разделы: что это; скриншот `docs/ui-preview.png`; правила (21:00, +5/+10, лимит 30 минут с понедельника 00:00, поведение после сна/полуночи); интерфейс и поповеры; установка (`release/Dissonance-Timer-Setup-1.0.0.exe`, per-user, без администратора, неподписанный установщик — возможен SmartScreen); где данные (`%APPDATA%\Dissonance Timer\state.json`), задача Планировщика `Dissonance Timer Shutdown`, автозапуск; ограничения (обход администратором; несколько пользователей Windows — независимые бюджеты; при полном выходе из системы персональная задача не запускается и ПК выключится сразу при следующем входе после 21:00 — выключение на экране входа потребовало бы прав администратора; после неудачной или отменённой вне приложения попытки выключения повтор в те же сутки не делается, следующая попытка — в 21:00 следующего дня, если приложение или задача живы; приложение и задача работают, пока пользователь вошёл в Windows, включая экран блокировки); разработка (`npm install`, `npm start`, `npm test`, `npm run test:e2e`, `npm run assets`, `npm run capture`, `npm run dist`); тестовый режим и что он никогда не выключает ПК; структура проекта; как удалить (установщик/параметры Windows → приложения; при необходимости удалить задачу и автозапуск вручную — это не функция интерфейса).

- [ ] **Step 5: Финальная проверка и коммит.**

Run: `npm test`; `npm run test:e2e`; `Test-Path 'release/Dissonance-Timer-Setup-1.0.0.exe'`; `Test-Path 'release/win-unpacked/Dissonance Timer.exe'`.
Expected: все тесты PASS, оба артефакта существуют; `docs/ui-preview.png` актуален; в репозитории нет `node_modules`, `release`, `artifacts` в индексе (они в `.gitignore`).

```bash
git add package.json package-lock.json README.md docs/ui-preview.png
git commit -m "package Dissonance Timer installer and document usage"
```

---

## Self-Review

- **Покрытие спецификации:** правила расписания и лимита → Task 1, 2, 4, 5; хранение и нормализация → Task 1, 2; Планировщик, `--scheduled-shutdown`, автозапуск, `shutdown.exe` → Task 3, 5, 6; интерфейс, поповеры, доступность, отсутствие запрещённых элементов → Task 5; Electron-безопасность, трей, закрытие окна → Task 5; тесты → Tasks 1–5; упаковка, README, финальная проверка → Task 6. Пробелов нет.
- **Согласованность имён:** `Snapshot` и `State` одинаковы в Task 1, 2, 4, 5; `rescheduleFallback/shutdownNow/enableAutoStart` совпадают в Task 3 и 4; `performAddTime` использует `controller.addTime`; `window.dissonance` совпадает в preload, renderer и E2E.
- **Review Focus:** все пять пунктов привязаны к конкретным тестам в задачах 1–5. Дополнительно проверка builder-ревью закрыта: перепланирование резервной задачи при смене суток и повторная попытка в новый дедлайн покрыты тестами `timer-controller.test.js`; ограничения при выходе из системы и после неудачной попытки зафиксированы в спецификации и README (Task 6).
- **Объём:** план описывает контракты, тестовые утверждения и алгоритмические развилки; рутинные тела функций оставлены исполнителю.
