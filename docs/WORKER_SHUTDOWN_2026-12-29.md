# Штатная остановка воркеров — 29 декабря 2026

## Причина

При `docker compose -f docker-compose.prod.yml up` пересоздание останавливалось
на `svoovi-api-tasks` и `bank-download-tasks`. Старые воркеры оставались запущены,
а новые контейнеры сайта, API и аналитики находились в состоянии `Created`.

В установленном `django-background-tasks` обработчик `SignalManager` на Unix
перехватывает `SIGTSTP` и завершает цикл после текущей задачи. `SIGTERM`, который
Docker использовал по умолчанию, этот обработчик не регистрирует. Воркеры
работают как PID 1; ожидание Docker продолжалось до `stop_grace_period: 1900s`
(31 минута 40 секунд).

## Исправление

В `docker-compose.yml` и `docker-compose.prod.yml` обоим воркерам добавлено:

```yaml
stop_signal: SIGTSTP
stop_grace_period: 1900s
```

Длительное ожидание сохранено для завершения выполняющейся задачи. Политика
`restart: unless-stopped` сохранена. Изменения применены на production
в `/root/docker/voovi` и в локальной рабочей копии.

Резервная копия исходных Compose-файлов на сервере:
`/root/voovi-worker-signal-20261229-144846/`.

## Восстановление и проверка

- Уже созданные веб-контейнеры запущены отдельно, пока Compose ожидал воркеры.
- Воркерам, которые уже останавливались через Compose, передан `SIGTSTP`.
  Docker events подтвердил их завершение с кодом 0.
- Исправленная конфигурация применена командой
  `docker compose -f docker-compose.prod.yml up -d --no-deps --no-build svoovi-api-tasks bank-download-tasks`.
  Команда завершилась с кодом 0; политика рестарта не отключалась.
- В `docker inspect` обоих новых воркеров подтверждены `StopSignal=SIGTSTP`,
  `StopTimeout=1900`, `RestartPolicy=unless-stopped`, `RestartCount=0`.
- Все семь production-контейнеров работают; downloader и Selenium healthy.
- Публичный HTTPS проверен с локальной машины: `voovi.voovi.ru` — 200,
  `s.voovi.ru` и `analitic.voovi.ru` — 302 на авторизацию.
- Обе Compose-конфигурации прошли `config -q`; три теста `tests/test_deploy.py`
  прошли. На установленной библиотеке отдельно проверено, что `SIGTSTP`
  устанавливает флаг штатного завершения.

Для последующих пересозданий воркеров Docker использует правильный сигнал
из Compose. Ручная отправка сигнала обычно не требуется.
