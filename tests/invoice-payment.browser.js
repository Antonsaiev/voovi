// Запуск с Playwright и локальным Chrome: node tests/invoice-payment.browser.js
// Все ответы локальные. Внешние вызовы и реальные записи исключены.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

function read(file) {
    return fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
}
const decimal = 'cdnjs.cloudflare.com_ajax_libs_decimal.js_9.0.0_decimal.min.js';
function template(name) {
    const html = read('analitic/templates/payments/' + name + '/index.html')
        .replace("{% include 'payments/invoice_edit_payment.html' %}", read('analitic/templates/payments/invoice_edit_payment.html'))
        .replace('{{ form.n_schet }}', '<input name="n_schet" required>')
        .replace(/{%.*?%}|{#.*?#}|{{.*?}}/g, '');
    const assets = ['jquery-3.5.1.js', 'jquery.tabledit.js', decimal, 'select2.min.js'];
    return '<!doctype html><style>.d-none{display:none!important}</style>' +
        assets.map(src => '<script src="/js/' + src + '"></script>').join('') + html;
}
const invoice = {
    schet_ns: 'TEST', schet_rand: '87', schet_skidka: '0', schet_price: '4900', schet_priceks: '700',
    schet_produkt: '9', produkti_parent: '5', produkti_name: 'Тест', schet_oplachenks: '1',
    schet_name: 'Фирма', schet_idkli: 1, schet_nomerschetks: 'K-1', schet_url: 'https://example.test/1',
    all_line_schets: [
        {tarif_id: 55, tarif_name: 'A', schet_kolvo: 1, schet_summ_skidka: 2900},
        {tarif_id: 56, tarif_name: 'Б', schet_kolvo: 1, schet_summ_skidka: 2000}
    ]
};
function legacy(form) {
    return '<!doctype html><script src="/js/' + decimal + '"></script>' +
        '<div id="invoice-payment-notice">Проверяем оплату…</div>' +
        (form ? '<p id="invoice-edit-details" hidden><a href="/invoice">Карточка счёта</a></p>' +
            '<form method="post"><fieldset disabled data-invoice-edit="87"><input id="skidka" type="number" value="10">' +
            '<input type="submit" name="submitsave" value="Сохранить"></fieldset></form>' :
            '<a hidden data-invoice-edit="87">Изменить список продуктов</a><a id="contact">Изменить данные</a>') +
        '<script src="/js/invoice-edit-payment.js"></script>';
}
function payments(pairs, rand = '87') {
    return pairs.map(([type, sum]) => '<span data-payment-direction="' + type + '" data-payment-amount="' + sum + '"></span>').join('') +
        '<span hidden data-payments-for="' + rand + '" data-payment-count="' + pairs.length + '"></span>';
}
async function run(browser) {
    const page = await browser.newPage({serviceWorkers: 'block'});
    page.setDefaultTimeout(3000);
    const errors = [], writes = [], requests = [];
    let status, receipts, evrika;
    page.on('pageerror', err => errors.push(err.message));
    page.on('dialog', async dialog => { errors.push(dialog.message()); await dialog.dismiss(); });
    await page.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        const pathname = url.pathname;
        const html = body => route.fulfill({contentType: 'text/html; charset=utf-8', body});
        const json = data => route.fulfill({json: data});
        requests.push(pathname);
        if (url.origin !== 'https://invoice.test') {
            errors.push(url.origin);
            return route.abort();
        }
        if (pathname.startsWith('/js/')) {
            const root = pathname.endsWith('/invoice-edit-payment.js') ? 'voovi.ru' : 'analitic/static';
            return route.fulfill({contentType: 'application/javascript', body: read(root + pathname)});
        }
        if (request.method() === 'GET') {
            if (pathname === '/tariffs') return html(template('EditTarifSchet'));
            if (pathname === '/search') return html(template('SearchBill'));
            if (pathname === '/form' || pathname === '/card') return html(legacy(pathname === '/form'));
            if (pathname === '/divoplata.php') return html(receipts);
            if (pathname === '/api/v1/schet/TEST/evrika') return json({bill_evrika: evrika});
            if (pathname === '/api/v1/failure') return json([]);
            if (pathname === '/api/v1/uslugi/5/produkti') return json([{id: 9, name: 'Тест'}]);
            if (pathname === '/api/v1/produkti/9/tarif') return json([{id:55,name:'A',price:2900},{id:56,name:'Б',price:2000}]);
        }
        if (pathname === '/api/v1/schet/' && request.method() === 'POST') {
            const ns = request.postDataJSON().schet;
            if (ns === 'ERROR') return route.fulfill({status: 503, body: 'Unavailable'});
            if (ns === 'PAID') return json({info_schet: {...invoice, schet_ns: ns, schet_priceks: '800'}});
            assert.equal(ns, 'TEST');
            return json({info_schet: invoice});
        }
        if (pathname === '/api/v1/payment-info' && request.method() === 'POST') {
            if (request.postDataJSON().schet === 'PAID') return json({payment_info: {id: 2}});
            assert.deepEqual(request.postDataJSON(), {schet: 'TEST'});
            if (status === 'error') return route.fulfill({status: 503, body: 'Unavailable'});
            return json({payment_info: {id: status}});
        }
        writes.push([request.method(), pathname, request.postDataJSON()]);
        return json('ok');
    });
    async function open(path, payment, hasEvrika = false) {
        status = payment;
        evrika = hasEvrika;
        writes.length = requests.length = 0;
        await page.goto('https://invoice.test/' + path + '?n_schet=TEST');
    }
    const warning = page.locator('#edit-warning');
    const save = page.locator('#save_new_tariff');
    for (const [id, message] of [[1,/полностью/], ['2',/частично/], [6,/переплата/],
        [5,/проверить оплату/], ['error',/проверить оплату/], [null,/проверить оплату/]]) {
        await open('tariffs', id);
        await warning.waitFor();
        assert.match(await warning.innerText(), message);
        assert.match(await page.locator('#CurrentTariff').innerText(), /4900/);
        assert.equal(await page.locator('#tariffChange input, #selectProduct, #save_new_tariff').count(), 0);
        assert.ok(!requests.some(r => r.endsWith('/tarif')));
        assert.deepEqual(writes, []);
    }
    await open('tariffs', 3, true);
    await warning.waitFor();
    assert.match(await warning.innerText(), /Бухгалтерии/);
    assert.equal(await save.count(), 0);
    for (const lateStatus of [2, 'error']) {
        await open('tariffs', 3);
        await page.locator('#discount-input').fill('20');
        status = lateStatus;
        await save.click();
        await warning.waitFor();
        assert.equal(await save.count(), 0);
        assert.deepEqual(writes, []);
    }
    await open('tariffs', 4);
    await page.locator('#discount-input').fill('20');
    await Promise.all([page.waitForRequest('**/api/v1/schet/'), save.click()]);
    await page.locator('#save_new_tariff:enabled').waitFor();
    assert.deepEqual(writes, [['PUT','/api/v1/schet/TEST',{skidka:'20', tarifs:[{id:55,kvo:1},{id:56,kvo:1}]}]]);
    console.log('Tariffs, partial and full payment, refunds, overpayment, Evrika, late payment, lookup failure — OK');

    const amount = page.locator('.supplier-amount');
    await open('search', 2);
    await warning.waitFor();
    await amount.dblclick();
    assert.equal(await amount.locator('input').count(), 0);
    assert.equal(await page.locator('td.tabledit-view-mode').count(), 2);
    await page.locator('td.tabledit-view-mode').first().dblclick();
    await page.locator('input[name="Номер счета Контура"]').fill('K-2');
    await Promise.all([page.waitForResponse('**/payments/EditSchet'), page.keyboard.press('Enter')]);
    assert.equal(writes.length, 1);
    assert.equal(writes[0][2]['Номер счета Контура'], 'K-2');
    assert.ok(!('Сумма Контура' in writes[0][2]));
    for (const id of [1,3]) {
        await open('search', 3);
        await amount.dblclick();
        await amount.locator('input').fill('900');
        status = id;
        await page.keyboard.press('Enter');
        await amount.locator('input').waitFor({state:'detached'});
        assert.equal(await amount.innerText(), id === 1 ? '700' : '900');
        assert.equal(writes.length, id === 1 ? 0 : 1);
        if (id === 3) assert.equal(writes[0][2]['Сумма Контура'], '900');
    }
    console.log('Supplier amount recheck and independent metadata edits — OK');

    await open('search', 3);
    await amount.waitFor();
    const search = page.locator('#poisk_payment input[name="n_schet"]');
    await search.fill('PAID');
    await search.press('Enter');
    await warning.filter({hasText: 'частично'}).waitFor();
    assert.equal(await amount.innerText(), '800');
    await amount.dblclick();
    assert.equal(await amount.locator('input').count(), 0);
    await search.fill('ERROR');
    await search.press('Enter');
    await page.locator('#result').filter({hasText: 'Не удалось'}).waitFor();
    assert.ok(await page.locator('#spinner').isHidden());
    assert.equal(await amount.count(), 0);
    await search.fill('TEST');
    await search.press('Enter');
    await amount.dblclick();
    assert.equal(await amount.locator('input').inputValue(), '700');
    assert.ok(await warning.isHidden());
    assert.deepEqual(writes, []);
    console.log('New search after a direct link, lock of the new invoice, lookup failure and recovery — OK');

    const notice = page.locator('#invoice-payment-notice');
    const discount = page.locator('#skidka');
    for (const p of [payments([[1,'0,01']]), payments([[1,100],[2,-99]]), payments([[1,100],[2,99]]),
        payments([[1,'?']]), payments([], '88'), '<html>Access denied</html>']) {
        receipts = p;
        await open('form');
        await notice.filter({hasNotText:'Проверяем'}).waitFor();
        assert.ok(await discount.isDisabled());
        assert.ok(await page.locator('[name=submitsave]').isDisabled());
        assert.ok(await page.locator('#invoice-edit-details a').isVisible());
        assert.deepEqual(writes, []);
    }
    receipts = payments([[1,100]]);
    await open('card');
    await notice.filter({hasText:'поступила'}).waitFor();
    assert.ok(await page.locator('[data-invoice-edit]').isHidden());
    assert.ok(await page.locator('#contact').isVisible());
    receipts = payments([[1,'0.30'],[2,'-0.10'],[2,'0,20']]);
    await open('form');
    await notice.waitFor({state:'hidden'});
    assert.ok(await discount.isEnabled());
    assert.ok(await page.locator('#invoice-edit-details').isHidden());
    receipts = payments([[1,'0.01']]);
    await discount.press('Enter');
    await notice.filter({hasText:'поступила'}).waitFor();
    assert.ok(await discount.isDisabled());
    assert.deepEqual(writes, []);
    receipts = payments([]);
    await open('form');
    await notice.waitFor({state:'hidden'});
    await Promise.all([page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes('/form?')),
        page.locator('[name=submitsave]').click()]);
    assert.equal(writes.length, 1);
    assert.equal(writes[0][2].submitsave, 'Сохранить');
    assert.deepEqual(errors, []);
    console.log('Legacy display, decimal amounts, returns, Enter, submit button and missing payment data — OK');
}
(async () => {
    const browser = await chromium.launch({channel: 'chrome', headless: true});
    try { await run(browser); } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
