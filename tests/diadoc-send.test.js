// Реальные обработчики страницы документов; HTTP и DOM подменены, отправок нет.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const template = fs.readFileSync(path.join(__dirname, '../analitic/templates/different/diadoc/index.html'), 'utf8');
const scripts = [...template.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]);
const source = scripts.join('\n');

function definition(name) {
    const match = source.match(new RegExp('function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?^\\}', 'm'));
    assert.ok(match, 'Missing handler: ' + name);
    return match[0];
}

function element(id) {
    const classes = new Set(['d-none']);
    return {
        id, disabled: false, checked: false, textContent: '', innerHTML: '', style: {},
        classList: {
            add: value => classes.add(value), remove: value => classes.delete(value),
            contains: value => classes.has(value),
            toggle: (value, enabled) => enabled ? classes.add(value) : classes.delete(value),
        },
    };
}

const elements = {};
const kinds = ['bill', 'contract', 'specification', 'upd', 'act', 'tn'];
const checkboxes = kinds.map(kind => elements['diadoc-' + kind + '-check'] = element('diadoc-' + kind + '-check'));
for (const kind of kinds) {
    const button = elements['diadoc-' + kind] = element('diadoc-' + kind);
    button.icon = element('icon');
    button.spinner = element('spinner');
    button.querySelector = selector => selector === '.spinner-container' ? button.spinner :
        selector.startsWith('i') ? button.icon : null;
    elements[button.id + '-td'] = element(button.id + '-td');
    elements['date-' + kind + '-button'] = element('date-' + kind + '-button');
}
for (const id of ['allCheck', 'change-contract-button', 'send-all-documents-button', 'diadoc-send-error']) {
    elements[id] = element(id);
}
const groupButton = elements['send-all-documents-button'];
groupButton.spinner = element('spinner');
groupButton.querySelector = selector => selector === '.spinner-container' ? groupButton.spinner : null;
groupButton.addEventListener = (event, handler) => { groupButton[event] = handler; };
const document = {
    getElementById: id => elements[id] || null,
    querySelectorAll: () => checkboxes,
    createElement: tag => {
        const node = element(tag);
        node.children = [];
        node.setAttribute = () => {};
        node.appendChild = child => node.children.push(child);
        node.replaceChild = (child, old) => { node.children[node.children.indexOf(old)] = child; };
        return node;
    },
};
elements.bill = element('bill');
const pending = [];
const $ = {ajax: options => pending.push(options)};
const context = vm.createContext({document, $, console: {log() {}, error() {}}});
const declarations = source.slice(source.indexOf('const DISABLED_CHECK_TYPES'), source.indexOf('function collectDocumentTypes'));
const names = ['getValueBetweenDashes', 'getValueAfterUnderscore', 'showSpinnerInElement',
    'hideSpinnerInElement', 'updateState', 'statusSendDocument', 'getStatusManyDocuments',
    'setDiadocSendError', 'sendDocumentDiadoc', 'ajaxRequest', 'fetchAndDisplayCounterpartyStatus'];
const groupStart = source.indexOf("document.getElementById('send-all-documents-button').addEventListener");
const groupEnd = source.indexOf('\n  });', groupStart);
assert.ok(groupStart > 0 && groupEnd > groupStart);
vm.runInContext(declarations + names.map(definition).join('\n') + '\n' + source.slice(groupStart, groupEnd + 7), context);

function failure(status, detail) {
    pending.shift().error({status, responseJSON: {detail}}, 'error', 'HTTP error');
}

async function main() {
    const single = elements['diadoc-bill'];
    const banner = elements['diadoc-send-error'];
    const reason = 'Диадок отклонил отправку (HTTP 400): <неверный документ>';
    const event = {currentTarget: single, preventDefault() {}};

    const one = context.sendDocumentDiadoc(event, 'status_document/fixture/bill');
    assert.equal(single.disabled, true);
    assert.equal(single.spinner.classList.contains('d-none'), false);
    failure(400, reason);
    await one;
    assert.equal(banner.textContent, reason);
    assert.equal(banner.innerHTML, '');
    assert.equal(banner.classList.contains('d-none'), false);
    assert.equal(elements['diadoc-bill-td'].title, reason);
    assert.equal(single.disabled, false);
    assert.equal(single.spinner.classList.contains('d-none'), true);
    assert.equal(elements['diadoc-upd'].disabled, true); // Другие отделы сохраняют запрет отправки УПД.

    checkboxes[0].checked = true;
    const many = groupButton.click.call(groupButton);
    assert.equal(banner.textContent, '');
    assert.equal(banner.classList.contains('d-none'), true);
    assert.equal(groupButton.disabled, true);
    assert.deepEqual(JSON.parse(pending[0].data), {types_documents: ['bill']});
    failure(402, 'Окончилась подписка на API диадок');
    await many;
    assert.equal(banner.textContent, 'Окончилась подписка на API диадок');
    assert.equal(groupButton.disabled, false);
    assert.equal(groupButton.spinner.classList.contains('d-none'), true);

    const fallback = context.ajaxRequest('send_diadoc/fixture', 'POST', {});
    pending.shift().error({status: 502, responseText: '<html>private traceback</html>'}, 'error', 'Bad Gateway');
    await assert.rejects(fallback, /HTTP 502/);
    const offline = context.ajaxRequest('send_diadoc/fixture', 'POST', {});
    pending.shift().error({status: 0}, 'error', '');
    await assert.rejects(offline, /Проверьте статус документов/);

    const counterparty = context.fetchAndDisplayCounterpartyStatus('fixture');
    failure(401, 'Ошибка авторизации отдела');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(counterparty.children[0].textContent, /Ошибка авторизации отдела/);
    assert.equal(counterparty.children[1].title, 'Ошибка авторизации отдела');

    const success = context.sendDocumentDiadoc(event, 'status_document/fixture/bill');
    pending.shift().success({
        SenderSignatureStatus: 'WaitingForSenderSignature',
        DocflowStatus: {PrimaryStatus: {StatusText: 'Ожидается подпись отправителя'}},
    });
    await success;
    assert.equal(single.disabled, true);
    assert.equal(elements['diadoc-bill-td'].title, 'Ожидается подпись отправителя');
    assert.equal(banner.textContent, '');
    assert.equal(single.spinner.classList.contains('d-none'), true);

    // У Майи доступны акты и одиночно, и вместе со счётом; УПД остаётся отключён.
    const act = elements['diadoc-act'];
    act.disabled = false;
    context.updateState();
    assert.equal(act.disabled, false);
    assert.equal(elements['diadoc-act-check'].disabled, false);
    const actSend = context.sendDocumentDiadoc({currentTarget: act, preventDefault() {}}, 'status_document/fixture/act');
    assert.match(pending[0].url, /status_document\/fixture\/act$/);
    const actWaiting = {
        SenderSignatureStatus: 'WaitingForSenderSignature',
        DocflowStatus: {PrimaryStatus: {StatusText: 'Ожидается подпись отправителя'}},
    };
    pending.shift().success(actWaiting);
    await actSend;
    assert.equal(act.disabled, true);
    assert.equal(act.spinner.classList.contains('d-none'), true);
    single.disabled = false;
    act.disabled = false;
    checkboxes.forEach(checkbox => { checkbox.checked = checkbox.id === 'diadoc-bill-check' || checkbox.id === 'diadoc-act-check'; });
    context.updateState();
    const actGroup = groupButton.click.call(groupButton);
    assert.deepEqual(JSON.parse(pending[0].data), {types_documents: ['bill', 'act']});
    pending.shift().success(['bill', 'act'].map(kind => ({DocumentInfo: {...actWaiting, CustomDocumentId: 'fixture_' + kind}})));
    await actGroup;
    assert.equal(single.disabled, true);
    assert.equal(act.disabled, true);
    assert.equal(elements['diadoc-upd'].disabled, true);
    assert.equal(groupButton.spinner.classList.contains('d-none'), true);

    // У Алексея сервер включает УПД. Исполняем те же обработчики с его флагом.
    const alexey = vm.createContext({document, $, console: {log() {}, error() {}}});
    const alexeyDeclarations = declarations.replace(/\{\{ upd_diadoc_enabled[^}]+\}\}/, 'true');
    vm.runInContext(alexeyDeclarations + names.map(definition).join('\n') + '\n' + source.slice(groupStart, groupEnd + 7), alexey);
    const upd = elements['diadoc-upd'];
    upd.disabled = false;
    alexey.updateState();
    assert.equal(upd.disabled, false);
    assert.equal(elements['diadoc-upd-check'].disabled, false);
    const updSend = alexey.sendDocumentDiadoc({currentTarget: upd, preventDefault() {}}, 'status_document/fixture/upd');
    assert.match(pending[0].url, /status_document\/fixture\/upd$/);
    const waiting = {
        SenderSignatureStatus: 'WaitingForSenderSignature',
        DocflowStatus: {PrimaryStatus: {StatusText: 'Ожидается подпись отправителя'}},
    };
    pending.shift().success(waiting);
    await updSend;
    assert.equal(upd.disabled, true);
    assert.equal(upd.spinner.classList.contains('d-none'), true);

    single.disabled = false;
    upd.disabled = false;
    checkboxes.forEach(checkbox => { checkbox.checked = checkbox.id === 'diadoc-bill-check' || checkbox.id === 'diadoc-upd-check'; });
    alexey.updateState();
    const updGroup = groupButton.click.call(groupButton);
    assert.deepEqual(JSON.parse(pending[0].data), {types_documents: ['bill', 'upd']});
    pending.shift().success(['bill', 'upd'].map(kind => ({DocumentInfo: {...waiting, CustomDocumentId: 'fixture_' + kind}})));
    await updGroup;
    assert.equal(single.disabled, true);
    assert.equal(upd.disabled, true);
    assert.equal(groupButton.spinner.classList.contains('d-none'), true);
    assert.equal(pending.length, 0);
    console.log('Diadoc send: errors, recovery, Maya acts, Alexey UPD and department restrictions — OK');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
