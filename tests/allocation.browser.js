// Запуск с локальным сервисом analitic, Chrome и Playwright: node tests/allocation.browser.js
// Рендерим настоящий шаблон на вымышленных данных. Все запросы браузера перехватываются.
'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {chromium} = require('playwright');

const html = execFileSync('docker', ['compose', 'exec', '-T', '-e', 'SQL_HOST=127.0.0.1',
    '-e', 'SQL_DATABASE=test_no_database', 'analitic', 'python', '-'], {
    encoding: 'utf8',
    input: `
import os, django
os.environ['DJANGO_SETTINGS_MODULE'] = 'ai_auto_voovi.settings'
django.setup()
from django.template.loader import render_to_string
from django.test import RequestFactory
request = RequestFactory().get('/payments/beznal/add')
print(render_to_string('payments/beznal/add_one.html', {
    'extended': True, 'inn_in_poisk': '0123456789',
    'pay_one': dict(random_key='TEST', sum='2000.00', kto_platit_name='Тест'),
    'payment_balance': dict(remaining_amount='2000.00', allocated_amount='0', refunded_amount='0'),
    'principals': [dict(id=1, name='Первая'), dict(id=2, name='Вторая')],
    'selected_principals': {1}
}, request=request))
`,
});

async function check(browser) {
    const page = await browser.newPage({serviceWorkers: 'block'});
    page.setDefaultTimeout(4000);
    const errors = [], writes = [];
    page.on('pageerror', e => errors.push(e.message));
    const invoice = {schet_ns: 'N1', schet_rand: 'R1', schet_price: '2200.00',
        schet_paid: '0.00', schet_remaining: '2200.00'};
    let respond, save;
    await page.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== 'https://payment.test') return route.abort();
        if (url.pathname === '/') return route.fulfill({contentType: 'text/html; charset=utf-8', body: html});
        if (url.pathname === '/payments/beznal/add/search') {
            const send = () => route.fulfill({json: {status: 'ok', schets: [invoice]}});
            if (url.searchParams.get('inn') === '1111111111') {
                respond = send;
                return;
            }
            return send();
        }
        if (url.pathname === '/payments/cashbox/remember') {
            save = body => route.fulfill({body});
            return;
        }
        if (request.method() !== 'GET') writes.push(url.pathname);
        return route.abort();
    });
    await page.goto('https://payment.test/');
    const inn = page.locator('#inn_search_input');
    const find = page.locator('#inn_search_button');
    const submit = page.locator('[name=oplata_go]');
    const preview = page.locator('#allocation_preview');
    const choice = page.locator('#invoice-choice-0');
    const org = page.locator('[name=cb][value="2"]');
    const cleared = async () => {
        assert.equal(await choice.count(), 0);
        assert.equal(await preview.inputValue(), '');
        assert.ok(await submit.isDisabled());
    };
    await choice.check();
    assert.equal(await page.locator('#principal_count').textContent(), '1');
    assert.deepEqual(JSON.parse(await preview.inputValue()).lines,
        [{number: 'N1', due: '2200.00', amount: '2000.00'}]);
    assert.match(await page.locator('[data-allocation]').textContent(), /2\s000 ₽Останется 200 ₽/);
    await page.locator('#partial_payment').check();
    await page.locator('#partial_amount').fill('1999.50');
    assert.match(await page.locator('#allocation_summary').textContent(), /1\s999,50 ₽.*0,50 ₽/);
    await inn.fill('1111111111');
    await cleared();
    await Promise.all([page.waitForRequest(/inn=1111111111/), find.click()]);
    await inn.fill('2222222222');
    const loaded = page.waitForResponse(/inn=1111111111/);
    await respond();
    await (await loaded).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await cleared();
    await find.click();
    await choice.check();
    await page.locator('#partial_payment').uncheck();
    assert.ok(await submit.isEnabled());
    await Promise.all([page.waitForRequest(/cashbox\/remember/), org.check()]);
    await cleared();
    assert.ok(await find.isDisabled());
    await save('OK');
    await choice.waitFor();
    assert.equal(await page.locator('#principal_count').textContent(), '2');
    assert.ok(!await choice.isChecked());
    await choice.check();
    await Promise.all([page.waitForRequest(/cashbox\/remember/), org.uncheck()]);
    await save('error');
    await page.getByText('Не удалось подтвердить выбор организаций').waitFor();
    await cleared();
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
}

(async () => {
    const browser = await chromium.launch({channel: 'chrome', headless: true});
    try {
        await check(browser);
        console.log('Allocation: preview, kopecks, stale search and organization changes — PASS');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
