# Sandhyadeep Courses

Course and PDF resource portal. Node 24+, no dependencies.

    npm start      # http://localhost:3000
    npm test

## Local accounts (created on first start, not in production)

| Role    | Username               | Password   |
|---------|------------------------|------------|
| Teacher | teacher@sandhyadeep.in | teacher123 |
| Student | student@sandhyadeep.in | student123 |

## Production

- Start with a fresh `data/` folder, `NODE_ENV=production` and `ADMIN_PASSWORD=<strong password>`.
- Serve behind an HTTPS reverse proxy (the session cookie is `Secure` in production).
- Back up `data/` (database and uploaded PDFs). It needs a persistent disk.
- Set `HOST=0.0.0.0` only if the proxy is not on the same machine.
# sandhyadeep_student_lib
- Uploads allow PDFs up to 100 MB. A reverse proxy must allow it too (nginx: `client_max_body_size 101m;`).
