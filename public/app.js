const app = document.getElementById('app');
const LOGO = 'https://sandhyadeep.in/wp-content/uploads/2024/07/sASas.png';
let user = null;

// Builds DOM nodes; strings become text nodes, so user data is never parsed as HTML.
function h(tag, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children.flat().filter(c => c !== null && c !== false));
  return el;
}

async function api(url, method = 'GET', body) {
  const raw = body instanceof Blob;
  const res = await fetch(url, {
    method,
    headers: body && !raw ? { 'Content-Type': 'application/json' } : {},
    body: body && !raw ? JSON.stringify(body) : body,
  });
  const data = await res.json();
  if (res.status === 401 && url !== '/api/login') { user = null; render(); }
  if (!res.ok) throw new Error(data.error);
  return data;
}

const logo = () => h('img', { src: LOGO, alt: 'Sandhyadeep', className: 'logo' });
let fieldIds = 0;
function field(label, props) {
  const input = h('input', { required: true, ...props });
  if (input.type !== 'password') return h('label', {}, label, input);
  input.id = `field-${++fieldIds}`;
  const eye = h('button', { type: 'button', className: 'secondary eye', textContent: '👁', title: 'Show password', ariaLabel: 'Show password' });
  eye.onclick = () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    eye.textContent = show ? '🙈' : '👁';
    eye.title = eye.ariaLabel = show ? 'Hide password' : 'Show password';
  };
  return h('div', { className: 'field' }, h('label', { htmlFor: input.id }, label), h('span', { className: 'password' }, input, eye));
}
const MOBILE_HINT = { inputMode: 'numeric', autocomplete: 'off', title: '10 digit mobile number' };
const FORGOT_URL = `https://wa.me/919422086335?text=${encodeURIComponent('नमस्कार, मी माझा पासवर्ड विसरले आहे / माझं लॉगिन उघडत नाही. मला नवीन पासवर्ड हवा आहे.')}`;
const formatDate = d => new Date(`${d}T00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const empty = message => h('p', { className: 'empty' }, message);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const badge = text => h('span', { className: 'badge' }, text);
const hero = (eyebrow, title, subtitle, stats = []) => h('section', { className: 'hero' },
  h('p', { className: 'eyebrow' }, eyebrow), h('h1', {}, title), subtitle && h('p', {}, subtitle),
  stats.length > 0 && h('dl', { className: 'stats' }, stats.map(([label, value, target]) =>
    h('div', {}, h('dt', {}, label), h('dd', {}, target ? jumpButton(label, value, target) : String(value))))));
// Scrolls instead of using a #link, because the hash is already used to route to a course.
const jumpButton = (label, value, target) => h('button', {
  type: 'button', className: 'jump', textContent: String(value), ariaLabel: `${label}: ${value}. Go to list`,
  onclick: () => document.getElementById(target).scrollIntoView({ behavior: 'smooth' }),
});
const pdfCount = courses => courses.reduce((n, c) => n + c.resources.length, 0);

// A form that shows its own errors and blocks double submits.
function form(onSubmit, ...children) {
  const error = h('p', { className: 'error', role: 'alert' });
  const el = h('form', {}, ...children, error);
  el.onsubmit = async e => {
    e.preventDefault();
    const buttons = el.querySelectorAll('button');
    buttons.forEach(b => (b.disabled = true));
    error.textContent = '';
    try { await onSubmit(new FormData(el), el); } catch (err) { error.textContent = err.message; }
    buttons.forEach(b => (b.disabled = false));
  };
  return el;
}

function removeButton(label, question, action) {
  return h('button', {
    className: 'secondary', type: 'button', textContent: label,
    onclick: async () => {
      if (!confirm(question)) return;
      try { await action(); await render(); } catch (err) { alert(err.message); }
    },
  });
}

function fileList(resources, canDelete) {
  if (!resources.length) return empty('No PDF resources yet.');
  return h('ul', { className: 'list' }, resources.map(r => h('li', {},
    h('span', { className: 'file' }, h('span', { className: 'file-icon', ariaHidden: 'true' }, 'PDF'), h('span', {}, r.name)),
    h('span', { className: 'actions' },
      h('a', { className: 'button', href: `/api/resources/${r.id}/download`, download: r.name, ariaLabel: `Download ${r.name}` }, 'Download'),
      canDelete && removeButton('Delete', `Delete ${r.name}? This cannot be undone.`, () => api(`/api/resources/${r.id}`, 'DELETE')),
    ))));
}

function loginView() {
  const roleOption = (value, label, checked) =>
    h('label', {}, h('input', { type: 'radio', name: 'role', value, checked }), label);
  return h('div', { className: 'login' }, h('div', { className: 'card' },
    h('div', { className: 'brand' }, logo(), h('p', {}, 'Courses & study resources')),
    form(async data => {
      user = await api('/api/login', 'POST', Object.fromEntries(data));
      history.pushState(null, '', `/${user.role}`);
      await render();
    },
      h('fieldset', { className: 'roles', ariaLabel: 'Sign in as' },
        roleOption('student', 'Student', true), roleOption('teacher', 'Teacher', false)),
      field('Email or username', { name: 'username', autocomplete: 'username' }),
      field('Password', { name: 'password', type: 'password', autocomplete: 'current-password' }),
      h('button', { className: 'wide' }, 'Sign in'),
    ),
    h('p', { className: 'forgot' }, h('a', { className: 'button secondary wide', href: FORGOT_URL, target: '_blank', rel: 'noopener' },
      'Password विसरलात? WhatsApp वर कळवा'))));
}

async function studentView() {
  const courses = await api('/api/courses');
  return [
    hero('Student dashboard', 'Welcome to Sandhyadeep Courses.', `Hi, ${user.name}. Please find your resources below.`,
      [['Courses', courses.length], ['PDF resources', pdfCount(courses)]]),
    courses.length ? h('div', { className: 'grid' }, courses.map(c => h('section', { className: 'card course' },
      h('h2', {}, c.name), h('p', { className: 'meta' }, badge(formatDate(c.date)), badge(plural(c.resources.length, 'PDF'))),
      fileList(c.resources, false),
    ))) : empty('No courses have been assigned to you yet.'),
  ];
}

// One student row with Edit and Delete; `details` go under the name, `extra` buttons beside them.
function studentItem(s, details, ...extra) {
  const editor = form(async data => {
    await api(`/api/students/${s.id}`, 'PATCH', Object.fromEntries(data));
    await render();
  }, h('div', { className: 'row' },
    field('Student name', { name: 'name', value: s.name, maxLength: 120 }),
    field('Username (mobile number)', { ...MOBILE_HINT, name: 'username', value: s.username, maxLength: 120 }),
    field('New password (blank = no change)', { name: 'password', type: 'password', required: false, minLength: 8, autocomplete: 'new-password' }),
    h('button', {}, 'Save')));
  editor.className = 'editor';
  editor.hidden = true;
  const edit = h('button', { type: 'button', className: 'secondary', textContent: 'Edit', ariaExpanded: 'false' });
  edit.onclick = () => {
    editor.hidden = !editor.hidden;
    edit.ariaExpanded = String(!editor.hidden);
  };
  return h('li', {},
    h('span', {}, `${s.name} (${s.username})`, details),
    h('span', { className: 'actions' }, edit, ...extra,
      removeButton('Delete student', `Delete student ${s.name} (${s.username})? Their login and course access will be removed. This cannot be undone.`,
        () => api(`/api/students/${s.id}`, 'DELETE'))),
    editor);
}

let studentQuery = ''; // kept across re-renders so a search survives Edit or Delete
function studentSection(students) {
  const results = h('div');
  const search = h('input', { type: 'search', inputMode: 'numeric', value: studentQuery, placeholder: 'Type a mobile number' });
  const show = () => {
    studentQuery = search.value;
    const q = studentQuery.trim().toLowerCase();
    const found = students.filter(s => s.username.toLowerCase().includes(q));
    results.replaceChildren(found.length ? h('ul', { className: 'list' }, found.map(s => studentItem(s,
      h('span', { className: 'meta enrolled' }, s.courses.length
        ? s.courses.map(c => badge(`${c.name} · ${formatDate(c.date)}`)) : badge('No course'))))) : empty('No student found.'));
  };
  search.oninput = show;
  show();
  return h('section', { className: 'card', id: 'students' }, h('h2', {}, 'Students'), h('label', {}, 'Search by mobile number', search), results);
}

async function teacherHome() {
  const [courses, students] = await Promise.all([api('/api/courses'), api('/api/students')]);
  return [
    hero('Welcome back', 'Teacher Dashboard', 'Manage your courses, resources and student access.',
      [['Courses', courses.length, 'courses'], ['PDF resources', pdfCount(courses), 'pdfs'], ['Students', students.length, 'students']]),
    h('section', { className: 'card' }, h('h2', {}, 'Create a course'),
      form(async data => {
        await api('/api/courses', 'POST', Object.fromEntries(data));
        await render();
      }, h('div', { className: 'row' },
        field('Course Name', { name: 'name', maxLength: 120 }),
        field('Course Date', { name: 'date', type: 'date' }),
        h('button', {}, 'Create course')))),
    h('h2', { className: 'section-title', id: 'courses' }, 'Courses'),
    courses.length ? h('div', { className: 'grid' }, courses.map(c => h('article', { className: 'card course' },
      h('h3', {}, c.name),
      h('p', { className: 'meta' }, badge(formatDate(c.date)), badge(plural(c.resources.length, 'PDF'))),
      h('a', { className: 'button', href: `#course-${c.id}`, ariaLabel: `Manage ${c.name}` }, 'Manage'),
    ))) : empty('No courses yet. Create the first one above.'),
    h('section', { className: 'card', id: 'pdfs' }, h('h2', {}, 'PDF resources'),
      pdfCount(courses) ? courses.filter(c => c.resources.length).map(c =>
        [h('h3', {}, `${c.name} · ${formatDate(c.date)}`), fileList(c.resources, false)]).flat() : empty('No PDF resources yet.')),
    studentSection(students),
  ];
}

async function teacherCourse(id) {
  const [course, students] = await Promise.all([api(`/api/courses/${id}`), api('/api/students')]);
  const enrolled = new Set(course.students.map(s => s.id));
  const available = students.filter(s => !enrolled.has(s.id));
  const addStudent = async body => { await api(`/api/courses/${id}/students`, 'POST', body); await render(); };

  return [
    h('p', {}, h('a', { className: 'back', href: '#' }, '← All courses')),
    hero(formatDate(course.date), course.name, null,
      [['PDF resources', course.resources.length], ['Students', course.students.length]]),

    h('section', { className: 'card' }, h('h2', {}, 'PDF resources'),
      form(async (_, el) => {
        const failed = [];
        for (const file of el.querySelector('input').files) {
          try { await api(`/api/courses/${id}/resources?name=${encodeURIComponent(file.name)}`, 'POST', file); }
          catch (err) { failed.push(`${file.name}: ${err.message}`); }
        }
        await render();
        if (failed.length) alert(`Not uploaded:\n${failed.join('\n')}`);
      }, h('div', { className: 'row' },
        field('Choose PDFs (up to 100 MB each)', { type: 'file', accept: '.pdf,application/pdf', multiple: true }),
        h('button', {}, 'Upload'))),
      fileList(course.resources, true)),

    h('section', { className: 'card' }, h('h2', {}, 'Students with access'),
      course.students.length ? h('ul', { className: 'list' }, course.students.map(s => studentItem(s, null,
        removeButton('Remove access', `Remove ${s.name} from this course?`,
          () => api(`/api/courses/${id}/students/${s.id}`, 'DELETE')),
      ))) : empty('No students added yet.'),
      available.length > 0 && form(data => addStudent({ studentId: Number(data.get('studentId')) }),
        h('div', { className: 'row' },
          h('label', {}, 'Existing student', h('select', { name: 'studentId' },
            available.map(s => h('option', { value: s.id }, `${s.name} (${s.username})`)))),
          h('button', {}, 'Give access'))),
      h('h3', {}, 'New student'),
      form(data => addStudent(Object.fromEntries(data)), h('div', { className: 'row' },
        field('Student name', { name: 'name', maxLength: 120 }),
        field('Username (10 digit mobile)', { ...MOBILE_HINT, name: 'username', pattern: '\\s*[0-9]{10}\\s*' }),
        field('Password (min 8)', { name: 'password', type: 'password', minLength: 8, autocomplete: 'new-password' }),
        h('button', {}, 'Create & add'))),
      h('h3', {}, 'Add many students'),
      form(async data => {
        const { added, skipped } = await api(`/api/courses/${id}/students/bulk`, 'POST', Object.fromEntries(data));
        await render();
        alert([`${plural(added, 'student')} added.`, skipped.length ? `${plural(skipped.length, 'line')} skipped:` : '',
          ...skipped.map(s => `Line ${s.line}${s.username ? ` (${s.username})` : ''}: ${s.reason}`)].filter(Boolean).join('\n'));
      },
        h('label', {}, 'One per line: name, mobile number, password', h('textarea', {
          name: 'lines', rows: 6, required: true, spellcheck: false, autocomplete: 'off', placeholder: 'Asha Patil, 9000000000, password123' })),
        h('button', {}, 'Create all & add'))),

    removeButton('Delete course', `Delete "${course.name}" and all its PDFs? This cannot be undone.`, async () => {
      await api(`/api/courses/${id}`, 'DELETE');
      history.replaceState(null, '', '/teacher');
    }),
  ];
}

let renders = 0;
async function render() {
  const turn = ++renders;
  if (!user) {
    history.replaceState(null, '', '/');
    return app.replaceChildren(loginView());
  }
  // Each role only ever lands on its own dashboard; the server enforces the data access.
  if (location.pathname !== `/${user.role}`) history.replaceState(null, '', `/${user.role}`);
  const courseId = /^#course-(\d+)$/.exec(location.hash)?.[1];
  let content;
  try {
    content = user.role === 'student' ? await studentView()
      : courseId ? await teacherCourse(courseId) : await teacherHome();
  } catch (err) {
    content = [h('p', { className: 'error' }, err.message), h('a', { href: '#' }, 'Back to dashboard')];
  }
  if (turn !== renders || !user) return; // a newer render replaced this one
  app.replaceChildren(
    h('header', {}, logo(), h('div', { className: 'actions' },
      h('span', { className: 'who' }, user.name),
      h('button', {
        className: 'secondary', textContent: 'Log out',
        onclick: async () => { await api('/api/logout', 'POST'); user = null; render(); },
      }))),
    h('main', {}, ...content.flat()),
  );
}

window.onhashchange = render;
window.onpopstate = render;
(async () => {
  try { user = await api('/api/me'); } catch { user = null; }
  await render();
})();
