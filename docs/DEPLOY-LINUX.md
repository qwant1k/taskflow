# Развёртывание TaskFlow на Linux-сервере по SSH

Инструкция для чистого сервера Ubuntu 22.04/24.04 или Debian 12. Основной вариант (А) использует Docker Compose: приложение и PostgreSQL в контейнерах, перед ними nginx с HTTPS. Вариант Б описывает запуск без Docker через systemd.

Команды выполняются на сервере под пользователем с `sudo`. Вместо `tasks.example.kz` подставьте имя своего сервера, вместо `user@server` подставьте свой логин и адрес.

---

## 0. Что понадобится

* Сервер с 2 vCPU, 2–4 ГБ ОЗУ и 20 ГБ диска. Этого хватает с запасом.
* SSH-доступ к нему.
* DNS-имя, указывающее на сервер (например, `tasks.example.kz`). Без имени можно работать по IP, но тогда HTTPS придётся делать самоподписанным сертификатом.
* Доступ сервера к GitHub (для `git clone`) и к Docker Hub (для образов `node` и `postgres`).
* Если нужен вход через AD: сетевой доступ с сервера к контроллеру домена по 636/tcp (LDAPS) или 389/tcp. Подробнее в [AD.md](AD.md).

## 1. Подключение и базовая подготовка

```bash
ssh user@server

sudo apt update && sudo apt -y upgrade
sudo apt -y install git curl ca-certificates ufw nginx
sudo timedatectl set-timezone Asia/Almaty      # ваш часовой пояс
```

Брандмауэр открывает только SSH и веб. Порт 3000 наружу не открываем:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw --force enable
sudo ufw status
```

## 2. Установка Docker

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
exit            # перезайдите по SSH, чтобы группа docker применилась
ssh user@server
docker version && docker compose version
```

## 3. Получение кода

Репозиторий приватный, поэтому серверу нужен ключ только на чтение (deploy key):

```bash
ssh-keygen -t ed25519 -f ~/.ssh/taskflow_deploy -N "" -C "taskflow-server"
cat ~/.ssh/taskflow_deploy.pub
```

Скопируйте выведенную строку в GitHub: **репозиторий → Settings → Deploy keys → Add deploy key**. Галочку «Allow write access» не ставьте. Затем:

```bash
cat >> ~/.ssh/config <<'EOF'
Host github-taskflow
  HostName github.com
  User git
  IdentityFile ~/.ssh/taskflow_deploy
  IdentitiesOnly yes
EOF

sudo mkdir -p /opt/taskflow && sudo chown $USER: /opt/taskflow
git clone github-taskflow:qwant1k/taskflow.git /opt/taskflow
cd /opt/taskflow
```

## 4. Настройка окружения (.env)

```bash
cp .env.example .env
chmod 600 .env
```

Сгенерируйте секреты и впишите их в `.env`:

```bash
echo "JWT_SECRET=$(openssl rand -base64 48 | tr -d '\n')"
echo "SETTINGS_KEY=$(openssl rand -base64 32 | tr -d '\n')"
echo "DB_PASSWORD=$(openssl rand -hex 24)"
nano .env
```

Минимум, который нужно задать:

| Переменная | Значение |
|---|---|
| `NODE_ENV` | `production` |
| `JWT_SECRET` | сгенерированная строка |
| `SETTINGS_KEY` | сгенерированная строка (шифрует пароль служебной учётки AD и выбранное подключение к БД) |
| `DB_PASSWORD` | сгенерированный пароль PostgreSQL |
| `ADMIN_PASSWORD` | оставьте **пустым**, тогда администратора создаст мастер первой настройки |
| `APP_BIND` | `127.0.0.1` (приложение доступно только через nginx) |
| `GROQ_API_KEY` / `LLM_*` | по желанию, для ИИ-оценки. Без них работает эвристика |

> Сохраните `.env` в надёжном месте (например, в менеджере паролей). Если потерять `JWT_SECRET`/`SETTINGS_KEY`, сохранённый пароль AD и выбранное из админки подключение к БД придётся вводить заново.

## 5. Первый запуск

```bash
cd /opt/taskflow
docker compose up -d --build
docker compose ps                     # оба контейнера должны быть Up (healthy)
docker compose logs app | tail -20
```

В журнале будет строка с одноразовым кодом:

```
[taskflow] Новая установка: откройте TaskFlow в браузере и завершите первоначальную настройку.
[taskflow] Код настройки: 7F3A-91C2-04BE  (действует до создания администратора)
```

## 6. Мастер первой настройки

Пока не создан администратор, лучше не выставлять систему наружу. Откройте её через SSH-туннель со своего компьютера:

```bash
# на своём компьютере (Windows: PowerShell, macOS/Linux: терминал)
ssh -L 3000:127.0.0.1:3000 user@server
```

Откройте в браузере `http://localhost:3000`. Появится экран **«Первый запуск»**:

1. Введите **код настройки** из журнала.
2. Укажите имя, email (это логин) и пароль администратора (не короче 10 символов), по желанию подразделение.
3. Нажмите «Создать администратора и войти».

После этого мастер отключается навсегда, и код больше не действует. Дальше в **Администрирование** можно настроить пользователей, Active Directory, справочники и сроки.

> Если ADMIN_PASSWORD задан в `.env`, мастер не появится: администратор `ADMIN_EMAIL` создаётся сразу. После первого входа удалите пароль из `.env`.

## 7. nginx и HTTPS

```bash
sudo cp /opt/taskflow/deploy/nginx-taskflow.conf /etc/nginx/sites-available/taskflow
sudo sed -i 's/tasks.example.kz/ВАШЕ_ИМЯ/' /etc/nginx/sites-available/taskflow
sudo ln -s /etc/nginx/sites-available/taskflow /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
```

**Сервер доступен из интернета.** Сертификат Let's Encrypt выпускается так:

```bash
sudo apt -y install certbot python3-certbot-nginx
sudo certbot --nginx -d ВАШЕ_ИМЯ --redirect -m admin@ваш-домен --agree-tos
```

Продление настраивается автоматически, проверка: `sudo certbot renew --dry-run`.

**Сервер только во внутренней сети.** Попросите у ИТ сертификат внутреннего УЦ на имя сервера (файлы `.crt` и `.key`) и добавьте в конфиг nginx:

```nginx
server {
    listen 443 ssl;
    server_name ВАШЕ_ИМЯ;
    ssl_certificate     /etc/ssl/taskflow/taskflow.crt;
    ssl_certificate_key /etc/ssl/taskflow/taskflow.key;
    client_max_body_size 30m;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
server { listen 80; server_name ВАШЕ_ИМЯ; return 301 https://$host$request_uri; }
```

Проверка: откройте `https://ВАШЕ_ИМЯ` и войдите администратором.

> nginx передаёт `X-Forwarded-For` своим значением `$remote_addr`. Так ограничение попыток входа по IP нельзя обойти поддельным заголовком. Не меняйте это на `$proxy_add_x_forwarded_for`.

## 8. Резервные копии

Скрипт `deploy/backup.sh` сохраняет дамп PostgreSQL, вложения и `.env` в `/var/backups/taskflow` и удаляет копии старше 14 дней:

```bash
sudo /opt/taskflow/deploy/backup.sh
sudo crontab -e
# добавить строку:
0 2 * * * /opt/taskflow/deploy/backup.sh >> /var/log/taskflow-backup.log 2>&1
```

Копии стоит регулярно уносить с сервера (на сетевое хранилище или другой сервер).

**Восстановление:**

```bash
cd /opt/taskflow
docker compose stop app
docker compose exec -T db pg_restore -U taskflow -d taskflow --clean --if-exists < /var/backups/taskflow/db_ДАТА.dump
docker compose run --rm -T --entrypoint sh app -c "tar -C /data -xzf -" < /var/backups/taskflow/uploads_ДАТА.tar.gz
docker compose start app
```

## 9. Обновление

```bash
cd /opt/taskflow
sudo ./deploy/backup.sh               # сначала резервная копия
git pull
docker compose up -d --build
docker compose logs -f app            # миграции схемы применяются при старте
```

Откат: `git checkout <предыдущий-коммит> && docker compose up -d --build`. Если новая версия уже изменила схему базы, сначала восстановите копию.

## 10. Полезные команды

```bash
docker compose ps                     # состояние
docker compose logs -f app            # журнал приложения
docker compose restart app            # перезапуск
docker compose exec db psql -U taskflow taskflow   # консоль БД
curl -s http://127.0.0.1:3000/api/health          # проверка, ответ {"ok":true}
```

---

## Вариант Б: без Docker (systemd + Node.js)

Подходит, если Docker на сервере запрещён. Для небольшой команды хватит SQLite, для PostgreSQL или SQL Server задайте `DATABASE_URL`.

```bash
# Node.js 22
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt -y install nodejs build-essential python3

# системный пользователь и каталоги
sudo useradd --system --home /var/lib/taskflow --shell /usr/sbin/nologin taskflow
sudo mkdir -p /var/lib/taskflow/uploads && sudo chown -R taskflow: /var/lib/taskflow

# код (шаг 3 выше) в /opt/taskflow, затем сборка
cd /opt/taskflow
npm ci --prefix server --omit=dev
npm ci --prefix web && npm run build
cp .env.example .env && chmod 600 .env
```

В `.env` дополнительно к шагу 4:

```
HOST=127.0.0.1
SQLITE_FILE=/var/lib/taskflow/taskflow.sqlite
UPLOAD_DIR=/var/lib/taskflow/uploads
# или серверная СУБД: DATABASE_URL=postgres://taskflow:пароль@127.0.0.1:5432/taskflow
```

Запуск как службы:

```bash
sudo chown root:taskflow /opt/taskflow/.env && sudo chmod 640 /opt/taskflow/.env
sudo cp deploy/taskflow.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now taskflow
journalctl -u taskflow -n 30          # здесь будет код настройки
```

Дальше шаги 6–7 (мастер, nginx, HTTPS). Резервная копия SQLite: `sqlite3 /var/lib/taskflow/taskflow.sqlite ".backup /var/backups/taskflow/db_$(date +%F).sqlite"` и архив каталога `uploads`. Обновление: `git pull`, обе команды `npm ci`, `npm run build`, затем `sudo systemctl restart taskflow`.

### Перенос данных с текущей Windows-установки

Если на Windows работает SQLite (`server\data\taskflow.sqlite`), а на сервере используется вариант Б с SQLite:

1. Остановите TaskFlow на Windows.
2. Скопируйте файл базы и папку `server\data\uploads` на сервер (например, `scp`) в `/var/lib/taskflow/`.
3. Выполните `sudo chown -R taskflow: /var/lib/taskflow` и запустите службу. Мастер не появится, потому что пользователи уже есть.

Для перехода с SQLite на PostgreSQL или SQL Server готового переноса записей пока нет (см. README).

---

## Если что-то не работает

| Симптом | Что проверить |
|---|---|
| `502 Bad Gateway` в браузере | `docker compose ps`, `docker compose logs app`. Приложение не запустилось или ещё стартует |
| `Задайте DB_PASSWORD в .env` при `docker compose up` | В `.env` не указан `DB_PASSWORD` |
| Код настройки потерян | `docker compose logs app \| grep "Код настройки"`. Код печатается при каждом запуске, пока не создан администратор |
| Все пользователи «вылетели» после перезапуска | Изменился `JWT_SECRET` или удалён файл `UPLOAD_DIR/.taskflow-secret` |
| Не загружаются большие файлы | `client_max_body_size` в nginx и `MAX_UPLOAD_MB` в `.env` |
| Не подключается AD | `nc -vz dc01.company.local 636` с сервера, затем «Проверить подключение» в настройках AD |
