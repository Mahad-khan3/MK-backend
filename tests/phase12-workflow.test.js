const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'phase12-test-secret';
process.env.CLIENT_URL = 'http://localhost:5173';

const modelsDir = path.join(__dirname, '..', 'models');
for (const file of fs.readdirSync(modelsDir)) {
  if (file.endsWith('.js')) require(path.join(modelsDir, file));
}

const { calculateAppraisal } = require('../utils/appraisalGrades');
const { resetConfiguredSchoolCache } = require('../utils/singleSchool');

const stores = new Map();
const REF_BY_PATH = {
  student: 'Student',
  teacher: 'Teacher',
  test: 'AcademicTest',
  feeHistory: 'FeeHistory',
  school: 'School',
};

const storeFor = (name) => {
  if (!stores.has(name)) stores.set(name, []);
  return stores.get(name);
};

const getPath = (doc, key) => String(key || '').split('.').reduce((value, part) => (
  value === null || value === undefined ? undefined : value[part]
), doc);

const isScalarObject = (value) => Boolean(value && typeof value === 'object' && (
  value instanceof Date || value._bsontype === 'ObjectId' || Array.isArray(value)
));

const sameValue = (left, right) => {
  if (left === right) return true;
  if (left === null || left === undefined || right === null || right === undefined) return false;
  if (left instanceof Date || right instanceof Date) return String(left) === String(right);
  if (left._bsontype === 'ObjectId' || right._bsontype === 'ObjectId') return String(left) === String(right);
  return String(left) === String(right);
};

const matchesOperators = (value, operators) => {
  for (const [operator, expected] of Object.entries(operators)) {
    const values = Array.isArray(value) ? value : [value];
    if (operator === '$in') {
      if (!values.some((item) => expected.some((candidate) => sameValue(item, candidate)))) return false;
      continue;
    }
    if (operator === '$nin') {
      if (values.some((item) => expected.some((candidate) => sameValue(item, candidate)))) return false;
      continue;
    }
    if (operator === '$ne') {
      if (values.some((item) => sameValue(item, expected))) return false;
      continue;
    }
    if (operator === '$exists') {
      if (Boolean(value !== undefined) !== Boolean(expected)) return false;
      continue;
    }
    if (operator === '$regex') {
      const regex = expected instanceof RegExp
        ? expected
        : new RegExp(String(expected), operators.$options || '');
      if (!values.some((item) => regex.test(String(item ?? '')))) return false;
      continue;
    }
    if (operator === '$options') continue;
    if (operator === '$gt') {
      if (!values.some((item) => Number(item) > Number(expected))) return false;
      continue;
    }
    if (operator === '$gte') {
      if (!values.some((item) => Number(item) >= Number(expected))) return false;
      continue;
    }
    if (operator === '$lt') {
      if (!values.some((item) => Number(item) < Number(expected))) return false;
      continue;
    }
    if (operator === '$lte') {
      if (!values.some((item) => Number(item) <= Number(expected))) return false;
      continue;
    }
    return false;
  }
  return true;
};

const matchesCondition = (value, condition) => {
  if (condition instanceof RegExp) return condition.test(String(value ?? ''));
  if (condition && typeof condition === 'object' && !isScalarObject(condition)) {
    return matchesOperators(value, condition);
  }
  const values = Array.isArray(value) ? value : [value];
  return values.some((item) => sameValue(item, condition));
};

const matches = (doc, filter = {}) => Object.entries(filter).every(([key, condition]) => {
  if (key === '$or') return condition.some((clause) => matches(doc, clause));
  if (key === '$and') return condition.every((clause) => matches(doc, clause));
  return matchesCondition(getPath(doc, key), condition);
});

const persist = async (name, doc) => {
  if ((name === 'School' || name === 'User') && doc.password && !/^\$2[aby]\$/.test(String(doc.password))) {
    doc.password = await bcrypt.hash(String(doc.password), 4);
  }
  if (name === 'Appraisal') {
    const result = calculateAppraisal(doc.parameters || [], doc.gradeRules || []);
    doc.score = result.score;
    doc.percentage = result.percentage;
    doc.grade = result.grade;
    if (doc.evaluationDate) {
      const date = new Date(doc.evaluationDate);
      doc.year = date.getFullYear();
      doc.month = date.toLocaleString('en-US', { month: 'long' });
      doc.monthIndex = date.getMonth() + 1;
    }
  }
  doc.updatedAt = new Date();
  const store = storeFor(name);
  const index = store.findIndex((item) => sameValue(item._id, doc._id));
  if (index >= 0) store[index] = doc;
  else store.push(doc);
  return doc;
};

const projectDoc = (doc, fields) => {
  const output = { ...doc };
  output.__modelName = doc.__modelName;
  if (fields) {
    const parts = String(fields).split(/\s+/).filter(Boolean);
    const excluded = parts.filter((part) => part.startsWith('-'));
    const included = parts.filter((part) => !part.startsWith('-'));
    if (excluded.length) {
      excluded.forEach((part) => delete output[part.slice(1)]);
    } else if (included.length) {
      const picked = {};
      included.forEach((part) => {
        if (Object.prototype.hasOwnProperty.call(output, part)) picked[part] = output[part];
      });
      if (!Object.prototype.hasOwnProperty.call(picked, '_id') && output._id !== undefined) picked._id = output._id;
      for (const key of Object.keys(output)) delete output[key];
      Object.assign(output, picked);
    }
  }
  output.__modelName = doc.__modelName;
  output.toObject = () => {
    const clone = { ...output };
    delete clone.toObject;
    delete clone.select;
    delete clone.save;
    delete clone.matchPassword;
    delete clone.deleteOne;
    delete clone.__modelName;
    return clone;
  };
  output.select = (nextFields) => projectDoc(output, nextFields);
  output.matchPassword = async (candidate) => {
    if (!output.password) return false;
    return bcrypt.compare(String(candidate), String(output.password));
  };
  output.save = async () => persist(output.__modelName, output);
  return output;
};

const populateDoc = (doc, fields) => {
  const paths = String(fields || '').split(/\s+/).filter(Boolean);
  paths.forEach((entry) => {
    const pathName = entry.split(':')[0];
    const refName = REF_BY_PATH[pathName];
    const value = doc[pathName];
    if (!refName || !value) return;
    const related = storeFor(refName).find((item) => sameValue(item._id, value));
    if (related) doc[pathName] = projectDoc(related);
  });
  return doc;
};

class Query {
  constructor(getter, single = false) {
    this.getter = getter;
    this.single = single;
    this.sortSpec = null;
    this.limitCount = null;
    this.selectFields = null;
    this.populateFields = [];
  }

  sort(spec) {
    this.sortSpec = spec;
    return this;
  }

  limit(count) {
    this.limitCount = count;
    return this;
  }

  select(fields) {
    this.selectFields = fields;
    return this;
  }

  populate(...args) {
    const fieldsArg = args.find((arg) => typeof arg === 'string' && !String(arg).startsWith('-'));
    this.populateFields.push(fieldsArg || args[0]);
    return this;
  }

  then(resolve, reject) {
    return this.exec().then(resolve, reject);
  }

  catch(reject) {
    return this.exec().catch(reject);
  }

  async exec() {
    const source = await this.getter();
    if (this.single) {
      if (!source) return null;
      let doc = projectDoc(source, this.selectFields);
      this.populateFields.forEach((fields) => { doc = populateDoc(doc, fields); });
      return doc;
    }
    let rows = [...source];
    if (this.sortSpec) {
      const entries = Object.entries(this.sortSpec);
      rows.sort((left, right) => {
        for (const [key, direction] of entries) {
          const a = getPath(left, key);
          const b = getPath(right, key);
          if (a === b) continue;
          if (a === undefined || a === null) return 1 * direction;
          if (b === undefined || b === null) return -1 * direction;
          if (a > b) return -1 * direction;
          if (a < b) return 1 * direction;
        }
        return 0;
      });
    }
    if (this.limitCount !== null) rows = rows.slice(0, this.limitCount);
    rows = rows.map((row) => projectDoc(row, this.selectFields));
    this.populateFields.forEach((fields) => {
      rows = rows.map((row) => populateDoc(row, fields));
    });
    return rows;
  }
}

const evaluateExpression = (doc, expression) => {
  if (typeof expression === 'string' && expression.startsWith('$')) return getPath(doc, expression.slice(1));
  if (!expression || typeof expression !== 'object') return expression;
  if (expression.$cond) {
    return evaluateExpression(doc, evaluateExpression(doc, expression.$cond[0]) ? expression.$cond[1] : expression.$cond[2]);
  }
  if (expression.$eq) {
    return sameValue(evaluateExpression(doc, expression.$eq[0]), evaluateExpression(doc, expression.$eq[1]));
  }
  return expression;
};

const aggregate = (name, pipeline = []) => {
  let rows = [...storeFor(name)];
  for (const stage of pipeline) {
    if (stage.$match) rows = rows.filter((row) => matches(row, stage.$match));
    if (stage.$group) {
      const grouped = new Map();
      rows.forEach((row) => {
        const keyValue = evaluateExpression(row, stage.$group._id);
        const key = JSON.stringify(keyValue ?? null);
        if (!grouped.has(key)) grouped.set(key, { _id: keyValue ?? null, source: [] });
        grouped.get(key).source.push(row);
      });
      rows = [...grouped.values()].map(({ _id, source }) => {
        const output = { _id };
        Object.entries(stage.$group).forEach(([field, accumulator]) => {
          if (field === '_id') return;
          if (accumulator.$sum !== undefined) {
            output[field] = source.reduce((total, row) => {
              const expression = accumulator.$sum;
              if (expression === 1) return total + 1;
              return total + (Number(evaluateExpression(row, expression)) || 0);
            }, 0);
          }
          if (accumulator.$push) output[field] = source.map((row) => evaluateExpression(row, accumulator.$push));
          if (accumulator.$first) output[field] = source.length ? evaluateExpression(source[0], accumulator.$first) : null;
        });
        return output;
      });
    }
    if (stage.$sort) {
      const entries = Object.entries(stage.$sort);
      rows.sort((left, right) => {
        for (const [key, direction] of entries) {
          const a = getPath(left, key);
          const b = getPath(right, key);
          if (a === b) continue;
          if (a > b) return -1 * direction;
          if (a < b) return 1 * direction;
        }
        return 0;
      });
    }
    if (stage.$limit) rows = rows.slice(0, stage.$limit);
  }
  return rows;
};

const applyUpdate = (doc, update = {}) => {
  Object.entries(update).forEach(([key, value]) => {
    if (!key.startsWith('$')) {
      if (key.includes('.')) {
        const parts = key.split('.');
        const last = parts.pop();
        let target = doc;
        parts.forEach((part) => {
          if (!target[part] || typeof target[part] !== 'object') target[part] = {};
          target = target[part];
        });
        target[last] = value;
      } else {
        doc[key] = value;
      }
      return;
    }
    if (key === '$set' || key === '$setOnInsert' || key === '$unset') {
      Object.entries(value || {}).forEach(([field, fieldValue]) => {
        if (key === '$unset') delete doc[field];
        else doc[field] = fieldValue;
      });
    }
    if (key === '$inc') {
      Object.entries(value || {}).forEach(([field, amount]) => {
        doc[field] = (Number(doc[field]) || 0) + Number(amount);
      });
    }
    if (key === '$max') {
      Object.entries(value || {}).forEach(([field, amount]) => {
        doc[field] = Math.max(Number(doc[field]) || 0, Number(amount) || 0);
      });
    }
    if (key === '$push') {
      Object.entries(value || {}).forEach(([field, item]) => {
        if (!Array.isArray(doc[field])) doc[field] = [];
        doc[field].push(item);
      });
    }
  });
};

const makeDoc = (name, data = {}) => {
  const doc = { ...data };
  doc.__modelName = name;
  if (!doc._id) doc._id = new mongoose.Types.ObjectId();
  if (!doc.createdAt) doc.createdAt = new Date();
  if (!doc.updatedAt) doc.updatedAt = new Date();
  if (name === 'School' && doc.status === undefined) doc.status = 'active';
  if (name === 'School' && doc.tokenVersion === undefined) doc.tokenVersion = 0;
  if (name === 'User' && doc.tokenVersion === undefined) doc.tokenVersion = 0;
  if (['Appraisal', 'Student', 'Employee', 'FeeHistory', 'SalaryHistory', 'AcademicTest', 'MarksEntry', 'Notice'].includes(name) && doc.isDeleted === undefined) doc.isDeleted = false;

  doc.toObject = () => {
    const clone = { ...doc };
    delete clone.toObject;
    delete clone.save;
    delete clone.select;
    delete clone.matchPassword;
    delete clone.deleteOne;
    delete clone.__modelName;
    return clone;
  };
  doc.select = (fields) => projectDoc(doc, fields);
  doc.deleteOne = async () => {
    const store = storeFor(name);
    const index = store.findIndex((item) => sameValue(item._id, doc._id));
    if (index >= 0) store.splice(index, 1);
  };
  doc.matchPassword = async (candidate) => {
    if (!doc.password) return false;
    return bcrypt.compare(String(candidate), String(doc.password));
  };
  doc.save = async () => persist(name, doc);
  return doc;
};

const patchModel = (name) => {
  const Model = mongoose.model(name);
  Model.create = async (data) => {
    const doc = makeDoc(name, data);
    await doc.save();
    return doc;
  };
  Model.find = (filter = {}) => new Query(async () => storeFor(name).filter((doc) => matches(doc, filter)));
  Model.findOne = (filter = {}) => new Query(async () => {
    const docs = storeFor(name).filter((doc) => matches(doc, filter));
    return docs[0] || null;
  }, true);
  Model.findById = (id) => Model.findOne({ _id: id });
  Model.countDocuments = async (filter = {}) => storeFor(name).filter((doc) => matches(doc, filter)).length;
  Model.exists = async (filter = {}) => {
    const doc = storeFor(name).find((item) => matches(item, filter));
    return doc ? { _id: doc._id } : null;
  };
  Model.findOneAndUpdate = async (filter = {}, update = {}, options = {}) => {
    let doc = storeFor(name).find((item) => matches(item, filter));
    if (!doc && options.upsert) doc = makeDoc(name, { ...filter });
    if (!doc) return null;
    applyUpdate(doc, update);
    await doc.save();
    return doc;
  };
  Model.findByIdAndUpdate = (id, update, options = {}) => Model.findOneAndUpdate({ _id: id }, update, options);
  Model.updateOne = async (filter = {}, update = {}) => {
    const doc = storeFor(name).find((item) => matches(item, filter));
    if (!doc) return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
    applyUpdate(doc, update);
    await doc.save();
    return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  };
  Model.deleteOne = async (filter = {}) => {
    const store = storeFor(name);
    const index = store.findIndex((item) => matches(item, filter));
    if (index < 0) return { acknowledged: true, deletedCount: 0 };
    store.splice(index, 1);
    return { acknowledged: true, deletedCount: 1 };
  };
  Model.aggregate = async (pipeline = []) => aggregate(name, pipeline);
  Model.distinct = async (field, filter = {}) => [...new Set(storeFor(name)
    .filter((doc) => matches(doc, filter))
    .map((doc) => getPath(doc, field))
    .filter((value) => value !== undefined))];
};

mongoose.modelNames().forEach(patchModel);

const {
  getSchoolDateInfo,
  dateKeyToDate,
  dateKeyInTimeZone,
  salaryDueDateSnapshot,
  processSchoolNotifications,
} = require('../services/notificationProcessor');

const app = require('../app');

let server;
let baseUrl;

const api = async (endpoint, { method = 'GET', token, body, formData } = {}) => {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${baseUrl}${endpoint}`, {
    method,
    headers,
    body: formData || (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await response.text();
  let data = text;
  try { data = JSON.parse(text); } catch {}
  return { status: response.status, data };
};

const ok = (result, status, label) => {
  assert.equal(result.status, status, `${label}: ${JSON.stringify(result.data)}`);
  return result.data;
};

const state = {};
const parameters = [
  { name: 'Teaching Quality', rating: 5, weight: 1 },
  { name: 'Subject Knowledge', rating: 4, weight: 1 },
  { name: 'Punctuality', rating: 4, weight: 1 },
  { name: 'Student Performance', rating: 5, weight: 1 },
  { name: 'Classroom Management', rating: 4, weight: 1 },
];

test.before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

test('Phase 12 full workflow', async (t) => {
  await t.test('Case 1: configured school admin login and dashboard', async () => {
    const school = await mongoose.model('School').create({
      schoolName: 'Phase 12 School',
      adminName: 'Phase 12 School',
      username: 'phase 12 school',
      password: 'Admin@12345',
      role: 'school_admin',
      isPrimaryAdmin: true,
      isVerified: true,
      status: 'active',
    });
    state.school = school;
    process.env.SINGLE_SCHOOL_ID = String(school._id);
    resetConfiguredSchoolCache();

    const login = await api('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'phase 12 school', password: 'Admin@12345' },
    });
    const data = ok(login, 200, 'admin login');
    assert.equal(data.role, 'school_admin');
    assert.ok(data.token);
    state.adminToken = data.token;

    const me = await api('/api/account/me', { token: state.adminToken });
    ok(me, 200, 'admin me');
    assert.equal(me.data.account.role, 'school_admin');
  });

  await t.test('Case 1b: public school registration is disabled', async () => {
    const status = await api('/api/auth/setup-status');
    const data = ok(status, 200, 'setup status');
    assert.equal(data.registrationEnabled, false);
    assert.equal(data.singleSchool, true);
    assert.equal(data.primaryAdminExists, true);

    const before = await mongoose.model('School').countDocuments({});
    const register = await api('/api/auth/register', {
      method: 'POST',
      body: {
        schoolName: 'Another School',
        password: 'Another@12345',
        confirmPassword: 'Another@12345',
      },
    });
    ok(register, 403, 'public registration rejected');
    assert.match(register.data.message, /registration is disabled/i);
    assert.equal(await mongoose.model('School').countDocuments({}), before);
  });

  await t.test('Case 2: admin creates student record without portal login', async () => {
    const created = await api('/api/students', {
      method: 'POST',
      token: state.adminToken,
      body: {
        name: 'Student One',
        fatherName: 'Father One',
        parentPhone: '03000000001',
        admissionDate: '2026-01-10',
        address: 'Phase Town',
        class: 'Class 1',
        section: 'A',
        academicYear: '2026',
        gender: 'Male',
        monthlyFee: 2000,
      },
    });
    const student = ok(created, 201, 'create student');
    assert.match(student.studentId, /^STU-\d{4}-\d{4}$/);
    assert.equal(student.credentials, undefined);
    state.student = student;

    const login = await api('/api/auth/login', {
      method: 'POST',
      body: { identifier: student.studentId.toLowerCase(), password: 'Student@123' },
    });
    ok(login, 401, 'student portal login is unavailable');

    const appSource = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'App.jsx'), 'utf8');
    assert.doesNotMatch(appSource, /student-dashboard|StudentDashboard/i);
  });

  await t.test('Case 3: admin creates teacher record without portal login', async () => {
    const created = await api('/api/teachers', {
      method: 'POST',
      token: state.adminToken,
      body: {
        name: 'Teacher One',
        fatherName: 'Teacher Father',
        phone: '03000000002',
        email: 'teacher@phase12.test',
        salary: 50000,
        joiningDate: '2026-01-01',
        assignedClasses: ['Class 1'],
        assignedSubjects: ['Mathematics'],
      },
    });
    const teacher = ok(created, 201, 'create teacher');
    assert.match(teacher.teacherId, /^TCH-\d{4}-\d{4}$/);
    assert.equal(teacher.credentials, undefined);
    state.teacher = teacher;

    const login = await api('/api/auth/login', {
      method: 'POST',
      body: { identifier: teacher.teacherId.toLowerCase(), password: 'Teacher@123' },
    });
    ok(login, 401, 'teacher portal login is unavailable');

    const appSource = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'App.jsx'), 'utf8');
    assert.doesNotMatch(appSource, /teacher-dashboard|TeacherDashboard/i);
  });

  await t.test('Case 4: appraisal calculates percentage and grade for teacher', async () => {
    const created = await api('/api/appraisals/appraisals', {
      method: 'POST',
      token: state.adminToken,
      body: {
        personType: 'Teacher',
        personId: state.teacher._id,
        period: 'Quarterly',
        evaluationDate: '2026-03-31',
        evaluatorName: 'Phase Admin',
        parameters,
        remarks: 'Strong performance',
        strengths: 'Classroom control',
        improvements: 'More written feedback',
        goals: 'Improve assessment quality',
        status: 'Final',
      },
    });
    const appraisal = ok(created, 201, 'create appraisal');
    assert.equal(appraisal.score, 4.4);
    assert.equal(appraisal.percentage, 88);
    assert.equal(appraisal.grade, 'B');
    state.appraisal = appraisal;
  });

  await t.test('Case 5: admin can manage all teacher records', async () => {
    const second = await api('/api/teachers', {
      method: 'POST',
      token: state.adminToken,
      body: {
        name: 'Teacher Two',
        fatherName: 'Second Father',
        phone: '03000000003',
        salary: 45000,
        joiningDate: '2026-01-02',
      },
    });
    const teacher = ok(second, 201, 'create second teacher');
    state.otherTeacher = teacher;

    const first = await api(`/api/teachers/${state.teacher._id}`, { token: state.adminToken });
    const data = ok(first, 200, 'admin can read first teacher record');
    assert.equal(String(data.teacher._id), String(state.teacher._id));

    const other = await api(`/api/teachers/${teacher._id}`, { token: state.adminToken });
    const otherData = ok(other, 200, 'admin can read second teacher record');
    assert.equal(String(otherData.teacher._id), String(state.otherTeacher._id));
  });

  await t.test('Case 5b: timetable assignments are validated, scoped and shown in profiles', async () => {
    const meta = await api('/api/timetable/meta', { token: state.adminToken });
    const metaData = ok(meta, 200, 'timetable metadata');
    assert.ok(metaData.periods.includes('First Period'));
    assert.ok(metaData.sectionsByClass['Class 1'].includes('A'));

    const primary = await api('/api/timetable', {
      method: 'POST',
      token: state.adminToken,
      body: {
        teacher: state.teacher._id,
        className: 'Class 1',
        section: 'A',
        subject: 'Mathematics',
        period: 'First Period',
        academicYear: '2026',
      },
    });
    const primaryAssignment = ok(primary, 201, 'create primary timetable assignment');
    assert.equal(primaryAssignment.class, 'Class 1');
    assert.equal(primaryAssignment.teacherName, 'Teacher One');

    const conflict = await api('/api/timetable', {
      method: 'POST',
      token: state.adminToken,
      body: {
        teacher: state.teacher._id,
        className: 'Class 2',
        section: 'B',
        subject: 'English',
        period: 'First Period',
        academicYear: '2026',
      },
    });
    const conflictData = ok(conflict, 409, 'teacher period conflict is rejected');
    assert.ok(conflictData.conflict);

    const other = await api('/api/timetable', {
      method: 'POST',
      token: state.adminToken,
      body: {
        teacher: state.otherTeacher._id,
        className: 'Class 1',
        section: 'A',
        subject: 'English',
        period: 'First Period',
        academicYear: '2026',
      },
    });
    ok(other, 201, 'different teacher can use the same period');

    const secondPeriod = await api('/api/timetable', {
      method: 'POST',
      token: state.adminToken,
      body: {
        teacher: state.teacher._id,
        className: 'Class 2',
        section: 'B',
        subject: 'Science',
        period: 'Second Period',
        academicYear: '2026',
      },
    });
    ok(secondPeriod, 201, 'same teacher can use another period');

    const schedule = await api(`/api/timetable/teacher/${state.teacher._id}`, { token: state.adminToken });
    assert.equal(ok(schedule, 200, 'teacher timetable').length, 2);

    const profile = await api(`/api/teachers/${state.teacher._id}`, { token: state.adminToken });
    const profileData = ok(profile, 200, 'teacher profile with timetable');
    assert.equal(profileData.teachingAssignments.length, 2);
    assert.ok(profileData.teachingAssignments.every((row) => String(row.teacher?._id || row.teacher) === String(state.teacher._id)));
    assert.ok(profileData.appraisals.length >= 1);

    const replaced = await api(`/api/timetable/teacher/${state.teacher._id}`, {
      method: 'PUT',
      token: state.adminToken,
      body: {
        academicYear: '2026',
        assignments: [{
          _id: primaryAssignment._id,
          className: 'Class 1',
          section: 'A',
          subject: 'Mathematics',
          period: 'First Period',
          academicYear: '2026',
        }],
      },
    });
    assert.equal(ok(replaced, 200, 'replace teacher timetable').assignments.length, 1);

    const classRows = await api('/api/timetable?class=Class%201', { token: state.adminToken });
    assert.equal(ok(classRows, 200, 'class timetable').length, 2);

    const classReplaced = await api('/api/timetable/class/Class%201', {
      method: 'PUT',
      token: state.adminToken,
      body: {
        academicYear: '2026',
        assignments: [{
          className: 'Class 1',
          section: 'A',
          subject: 'English',
          period: 'Second Period',
          teacher: state.teacher._id,
          academicYear: '2026',
        }],
      },
    });
    assert.equal(ok(classReplaced, 200, 'replace class timetable').assignments.length, 1);

    const salary = await api('/api/salaries', {
      method: 'POST',
      token: state.adminToken,
      body: {
        teacher: state.teacher._id,
        month: 'February',
        year: 2026,
        monthlySalary: 50000,
        paidAmount: 50000,
      },
    });
    const salaryData = ok(salary, 201, 'salary payment');
    assert.equal(salaryData.salaryHistory.payee.name, 'Teacher One');
  });

  await t.test('Case 6: admin can manage all student records', async () => {
    const second = await api('/api/students', {
      method: 'POST',
      token: state.adminToken,
      body: {
        name: 'Student Two',
        fatherName: 'Father Two',
        parentPhone: '03000000004',
        admissionDate: '2026-01-11',
        address: 'Phase Town',
        class: 'Class 2',
        section: 'B',
        academicYear: '2026',
        gender: 'Female',
        monthlyFee: 2000,
      },
    });
    const student = ok(second, 201, 'create second student');
    state.otherStudent = student;

    const first = await api(`/api/students/${state.student._id}`, { token: state.adminToken });
    const data = ok(first, 200, 'admin can read first student record');
    assert.equal(String(data.student._id), String(state.student._id));

    const other = await api(`/api/students/${student._id}`, { token: state.adminToken });
    const otherData = ok(other, 200, 'admin can read second student record');
    assert.equal(String(otherData.student._id), String(state.otherStudent._id));
  });

  await t.test('Case 6b: admission identifiers and class sections are generated by the backend', async () => {
    const meta = await api('/api/students/meta', {
      token: state.adminToken,
    });
    const metaData = ok(meta, 200, 'admission metadata');
    assert.ok(Array.isArray(metaData.classes));
    assert.ok(metaData.sectionsByClass['Class 1'].includes('A'));
    const preview = await api('/api/students/meta?year=2026&class=Class%203&section=A', { token: state.adminToken });
    const previewData = ok(preview, 200, 'identifier preview');
    assert.match(previewData.nextStudentId, /^STU-2026-\d{4}$/);
    assert.match(previewData.nextAdmissionNumber, /^ADM-2026-\d{4}$/);
    assert.match(previewData.nextRollNumber, /^\d{2}$/);

    const invalid = await api('/api/students', {
      method: 'POST',
      token: state.adminToken,
      body: {
        name: 'Missing Year',
        fatherName: 'Missing Father',
        parentPhone: '03000000010',
        admissionDate: '2026-11-30',
        address: 'Phase Town',
        class: 'Class 3',
        section: 'A',
        gender: 'Male',
        monthlyFee: 1500,
      },
    });
    ok(invalid, 400, 'academic year is required');

    const now = new Date();
    const feeMonth = now.toLocaleString('en-US', { month: 'long' });
    const feeYear = now.getFullYear();
    const base = {
      fatherName: 'Roll Father',
      parentPhone: '03000000011',
      admissionDate: `${feeYear}-${String(now.getMonth() + 1).padStart(2, '0')}-15`,
      address: 'Phase Town',
      class: 'Class 3',
      section: 'A',
      academicYear: String(feeYear),
      gender: 'Male',
      monthlyFee: 1500,
      feeMonth,
      feeYear,
    };
    const [firstRes, secondRes] = await Promise.all([
      api('/api/students', {
        method: 'POST',
        token: state.adminToken,
        body: {
          ...base,
          name: 'Roll Test One',
          studentId: 'FAKE-ID',
          admissionNumber: 'FAKE-ADMISSION',
          rollNumber: '99',
          paidCurrentMonth: true,
        },
      }),
      api('/api/students', {
        method: 'POST',
        token: state.adminToken,
        body: { ...base, name: 'Roll Test Two', parentPhone: '03000000012', paidCurrentMonth: false },
      }),
    ]);
    const first = ok(firstRes, 201, 'create first roll student');
    const second = ok(secondRes, 201, 'create second roll student');
    assert.notEqual(first.studentId, 'FAKE-ID');
    assert.notEqual(first.admissionNumber, 'FAKE-ADMISSION');
    assert.notEqual(first.rollNumber, '99');
    assert.equal(first.academicYear, String(feeYear));
    assert.deepEqual([first.rollNumber, second.rollNumber], ['01', '02']);

    const feeHistory = await api(`/api/fees/student/${first._id}`, { token: state.adminToken });
    const fees = ok(feeHistory, 200, 'admission fee history');
    assert.equal(fees.filter((fee) => fee.month === feeMonth && fee.year === feeYear).length, 1);
    assert.equal(fees.find((fee) => fee.month === feeMonth && fee.year === feeYear).paymentStatus, 'Paid');
  });

  await t.test('Case 7: password change revokes old session and old password', async () => {
    const changed = await api('/api/account/change-password', {
      method: 'POST',
      token: state.adminToken,
      body: {
        currentPassword: 'Admin@12345',
        newPassword: 'Admin@67890',
        confirmPassword: 'Admin@67890',
      },
    });
    ok(changed, 200, 'change admin password');

    const revoked = await api('/api/account/me', { token: state.adminToken });
    ok(revoked, 401, 'old token revoked');

    const oldLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'phase 12 school', password: 'Admin@12345' },
    });
    ok(oldLogin, 401, 'old password rejected');

    const newLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'phase 12 school', password: 'Admin@67890' },
    });
    const data = ok(newLogin, 200, 'new password accepted');
    state.adminToken = data.token;
  });

  await t.test('Case 8: fees, salary and academic reports still work', async () => {
    const fee = await api('/api/fees', {
      method: 'POST',
      token: state.adminToken,
      body: {
        student: state.student._id,
        month: 'January',
        year: 2026,
        monthlyFee: 2000,
        paidAmount: 2000,
        paymentMethod: 'Cash',
      },
    });
    const feeData = ok(fee, 201, 'create fee record');
    assert.equal(feeData.feeHistory.paymentStatus, 'Paid');

    const salary = await api('/api/salaries', {
      method: 'POST',
      token: state.adminToken,
      body: {
        teacher: state.teacher._id,
        month: 'January',
        year: 2026,
        monthlySalary: 50000,
        paidAmount: 25000,
        paymentMethod: 'Bank',
      },
    });
    const salaryData = ok(salary, 201, 'create salary record');
    assert.equal(salaryData.salaryHistory.paymentStatus, 'Partially Paid');

    const academicTest = await api('/api/academics/tests', {
      method: 'POST',
      token: state.adminToken,
      body: {
        name: 'Monthly Test',
        subject: 'Mathematics',
        className: 'Class 1',
        section: 'A',
        totalMarks: 100,
        passingMarks: 40,
        testDate: '2026-02-15',
        rankingEnabled: true,
      },
    });
    const testData = ok(academicTest, 201, 'create academic test');
    state.academicTest = testData;

    const marks = await api(`/api/academics/tests/${testData._id}/marks`, {
      method: 'POST',
      token: state.adminToken,
      body: { student: state.student._id, marksObtained: 82, remarks: 'Good work' },
    });
    const marksData = ok(marks, 201, 'save marks');
    assert.equal(marksData.percentage, 82);

    const report = await api('/api/academics/reports/results', { token: state.adminToken });
    const reportData = ok(report, 200, 'academic results report');
    assert.ok(Array.isArray(reportData.rows || reportData.results || reportData));
  });

  await t.test('Case 8b: invoices, partial payments, previous dues and monthly reports', async () => {
    const config = await api(`/api/invoices/student/${state.student._id}/fee`, {
      method: 'PATCH',
      token: state.adminToken,
      body: { monthlyFee: 3000, feeDueDay: 12 },
    });
    const configData = ok(config, 200, 'update student fee configuration');
    assert.equal(configData.monthlyFee, 3000);

    const generate = async (month) => api('/api/invoices/generate-month', {
      method: 'POST',
      token: state.adminToken,
      body: { month, year: 2026, dueDate: '2027-01-10', studentIds: [state.student._id] },
    });

    const february = ok(await generate('February'), 201, 'generate February invoices');
    assert.equal(february.created, 1);
    assert.equal(february.reused, 0);
    const again = ok(await generate('February'), 201, 'generation is idempotent');
    assert.equal(again.created, 0);
    assert.equal(again.reused, 1);

    const invoices = ok(await api('/api/invoices?month=February&year=2026', { token: state.adminToken }), 200, 'list February invoices');
    assert.equal(invoices.length, 1);
    const februaryInvoice = invoices[0];
    assert.equal(februaryInvoice.payableAmount, 3000);
    assert.equal(februaryInvoice.previousDueAmount, 0);
    assert.equal(februaryInvoice.balanceAmount, 3000);
    assert.equal(februaryInvoice.paymentStatus, 'Pending');

    const partial = ok(await api(`/api/invoices/${februaryInvoice._id}/payments`, {
      method: 'POST',
      token: state.adminToken,
      body: { amount: 1200, paymentMethod: 'Cash', transactionId: 'TX-FEB-001' },
    }), 201, 'record partial payment');
    assert.equal(partial.invoice.paymentStatus, 'Partially Paid');
    assert.equal(partial.invoice.balanceAmount, 1800);

    ok(await api(`/api/invoices/${februaryInvoice._id}/payments`, {
      method: 'POST',
      token: state.adminToken,
      body: { amount: 500, transactionId: 'TX-FEB-001' },
    }), 409, 'duplicate payment reference blocked');

    const settled = ok(await api(`/api/invoices/${februaryInvoice._id}/payments`, {
      method: 'POST',
      token: state.adminToken,
      body: { amount: 1800, paymentMethod: 'Cash', transactionId: 'TX-FEB-002' },
    }), 201, 'settle February invoice');
    assert.equal(settled.invoice.paymentStatus, 'Paid');
    assert.equal(settled.invoice.balanceAmount, 0);

    const html = await api(`/api/invoices/${februaryInvoice._id}/html`, { token: state.adminToken });
    assert.equal(html.status, 200);
    assert.match(String(html.data), /Monthly Fee Invoice/);

    ok(await generate('March'), 201, 'generate March invoices');
    const march = ok(await api('/api/invoices?month=March&year=2026', { token: state.adminToken }), 200, 'list March invoices');
    ok(await api(`/api/invoices/${march[0]._id}/payments`, {
      method: 'POST',
      token: state.adminToken,
      body: { amount: 500, transactionId: 'TX-MAR-001' },
    }), 201, 'leave March partially unpaid');

    ok(await generate('April'), 201, 'generate April invoices');
    const april = ok(await api('/api/invoices?month=April&year=2026', { token: state.adminToken }), 200, 'list April invoices');
    assert.equal(april[0].previousDueAmount, 2500);
    assert.equal(april[0].payableAmount, 3000);
    assert.equal(april[0].balanceAmount, 3000);

    const admissionOutstanding = 2000 + 2000 + 1500;
    const report = ok(await api('/api/invoices/reports/monthly?month=April&year=2026', { token: state.adminToken }), 200, 'monthly invoice report');
    assert.equal(report.totalInvoices, 1);
    assert.equal(report.expectedRevenue, 3000);
    assert.equal(report.outstandingBalance, 5500 + admissionOutstanding);

    const cleared = ok(await api(`/api/fees/pay-all/${state.student._id}`, {
      method: 'POST',
      token: state.adminToken,
      body: { paymentMethod: 'Cash' },
    }), 200, 'clear all pending invoice balances');
    assert.equal(cleared.count, 3);

    const finalReport = ok(await api('/api/invoices/reports/monthly?month=April&year=2026', { token: state.adminToken }), 200, 'final invoice report');
    assert.equal(finalReport.outstandingBalance, admissionOutstanding - 2000);
    assert.equal(finalReport.collectedAgainstInvoices, 3000);
  });

  await t.test('Case 8c: automated category notifications and school notification config', async () => {
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const pad = (value) => String(value).padStart(2, '0');
    const now = new Date();
    const { timeZone, todayKey, todayDate } = getSchoolDateInfo(state.school, now);
    const [todayYear, todayMonth, todayDay] = todayKey.split('-').map(Number);

    await mongoose.model('School').updateOne({ _id: state.school._id }, {
      timezone: 'Asia/Karachi',
      salaryConfig: { dueDay: 5 },
    });
    const dateOfBirth = new Date(Date.UTC(2000, todayMonth - 1, todayDay));
    await mongoose.model('Student').updateOne({ _id: state.student._id }, {
      dateOfBirth,
      status: 'Active',
      isDeleted: false,
    });

    let salaryYear = todayYear;
    let salaryMonthIndex = todayMonth - 1;
    let salaryDueDay = Math.max(1, todayDay - 2);
    let joiningDate = new Date(Date.UTC(salaryYear, salaryMonthIndex, 1));
    if (todayDay < 4) {
      const previousMonth = new Date(Date.UTC(todayYear, todayMonth - 2, 1));
      salaryYear = previousMonth.getUTCFullYear();
      salaryMonthIndex = previousMonth.getUTCMonth();
      salaryDueDay = 28;
      joiningDate = previousMonth;
    }
    await mongoose.model('Teacher').updateOne({ _id: state.teacher._id }, {
      dateOfBirth,
      status: 'Active',
      isDeleted: false,
      salaryDueDay,
      joiningDate,
    });

    const invoiceDueDate = new Date(todayDate.getTime() - 4 * 86400000);
    const invoice = await mongoose.model('Invoice').create({
      school: state.school._id,
      student: state.student._id,
      month: months[invoiceDueDate.getUTCMonth()],
      monthIndex: invoiceDueDate.getUTCMonth(),
      year: invoiceDueDate.getUTCFullYear(),
      invoiceNumber: 'INV-REM-001',
      issueDate: new Date(invoiceDueDate.getTime() - 86400000),
      dueDate: invoiceDueDate,
      monthlyFee: 3000,
      payableAmount: 3000,
      paidAmount: 1000,
      remainingAmount: 2000,
      paymentStatus: 'Partially Paid',
      invoiceStatus: 'Partially Paid',
      createdAt: new Date(now.getTime() - 6 * 86400000),
    });

    const schoolDoc = await mongoose.model('School').findById(state.school._id);
    const teacherDoc = await mongoose.model('Teacher').findById(state.teacher._id);
    const snapshot = salaryDueDateSnapshot({ school: schoolDoc, teacher: teacherDoc, year: salaryYear, monthIndex: salaryMonthIndex });
    const salary = await mongoose.model('SalaryHistory').create({
      school: state.school._id,
      teacher: state.teacher._id,
      teacherModel: 'Teacher',
      payeeName: state.teacher.name,
      month: months[salaryMonthIndex],
      monthIndex: salaryMonthIndex,
      year: salaryYear,
      monthlySalary: 50000,
      paidAmount: 10000,
      remainingAmount: 40000,
      paymentStatus: 'Partially Paid',
      dueDate: snapshot.dueDate,
      dueDateKey: snapshot.dueDateKey,
      paymentDate: new Date(now.getTime() - 2 * 86400000),
    });

    const run = await processSchoolNotifications(state.school._id, now);
    assert.ok(run.birthdays >= 1);
    assert.ok(run.fees >= 1);
    assert.ok(run.salaries >= 1);

    const CategoryNotification = mongoose.model('CategoryNotification');
    const active = await CategoryNotification.find({ school: state.school._id, status: 'Active' });
    const feeNotes = active.filter((item) => item.category === 'Student Fee Reminder' && item.referenceId === String(invoice._id));
    const salaryNotes = active.filter((item) => item.category === 'Teacher Salary Reminder' && item.referenceId === String(salary._id));
    assert.ok(feeNotes.length >= 1);
    assert.ok(salaryNotes.length >= 1);
    assert.equal(feeNotes[0].personType, 'Student');
    assert.equal(feeNotes[0].amount, 2000);
    assert.equal(feeNotes[0].dueDateKey, dateKeyInTimeZone(invoice.dueDate, timeZone));
    assert.match(feeNotes[0].message, /monthly fee is still unpaid/);
    assert.equal(salaryNotes[0].personType, 'Teacher');
    assert.equal(salaryNotes[0].amount, 40000);
    assert.equal(salaryNotes[0].monthLabel, `${months[salaryMonthIndex]} ${salaryYear}`);
    assert.match(salaryNotes[0].message, /salary for .* is still unpaid/);

    const birthdayNotes = await mongoose.model('BirthdayNotification').find({
      school: state.school._id,
      personType: 'Student',
      personId: state.student._id,
      notificationDate: todayDate,
    });
    assert.equal(birthdayNotes.length, 1);
    assert.equal(birthdayNotes[0].message, `Today is ${state.student.name}'s Birthday!`);
    assert.equal(birthdayNotes[0].ageTurning, Number(todayYear) - 2000);

    const countBefore = await CategoryNotification.countDocuments({ school: state.school._id });
    await processSchoolNotifications(state.school._id, now);
    assert.equal(await CategoryNotification.countDocuments({ school: state.school._id }), countBefore);

    const settings = ok(await api('/api/settings', { token: state.adminToken }), 200, 'notification settings reread');
    assert.equal(settings.timezone, 'Asia/Karachi');
    assert.equal(settings.salaryConfig.dueDay, 5);

    const summary = ok(await api('/api/notifications/summary', { token: state.adminToken }), 200, 'notification summary');
    assert.ok(summary.categories.birthdays.total >= 1);
    assert.ok(summary.categories.fees.active >= feeNotes.length);
    assert.ok(summary.categories.salaries.active >= salaryNotes.length);
    assert.ok(summary.todayBirthdays >= 1);

    const list = ok(await api('/api/notifications/reminders?category=all&status=all', { token: state.adminToken }), 200, 'reminder list');
    assert.equal(list.category, 'all');
    assert.ok(list.notifications.some((item) => item.referenceId === String(invoice._id)));
    assert.ok(list.notifications.some((item) => item.referenceId === String(salary._id)));
    const single = ok(await api(`/api/notifications/reminders/${feeNotes[0]._id}`, { token: state.adminToken }), 200, 'single reminder');
    assert.equal(String(single._id), String(feeNotes[0]._id));

    const feed = ok(await api('/api/notifications/feed', { token: state.adminToken }), 200, 'notification feed');
    assert.ok(Array.isArray(feed.reminders));
    const overview = ok(await api('/api/dashboard/overview', { token: state.adminToken }), 200, 'dashboard overview with notifications');
    assert.ok(overview.notificationCategories.fees.active >= feeNotes.length);
    assert.ok(Array.isArray(overview.notificationFeed));

    const marked = ok(await api(`/api/notifications/reminders/${feeNotes[0]._id}/read`, {
      method: 'PATCH',
      token: state.adminToken,
      body: { isRead: true },
    }), 200, 'mark reminder read');
    assert.equal(marked.isRead, true);

    const createdAccountant = ok(await api('/api/users', {
      method: 'POST',
      token: state.adminToken,
      body: {
        role: 'accountant',
        name: 'Reminder Accountant',
        email: 'reminder-accountant@phase12.test',
        username: 'reminderaccountant',
        password: 'Account@123',
      },
    }), 201, 'create accountant for notification access check');
    assert.ok(createdAccountant);
    const accountantLogin = ok(await api('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'reminderaccountant', password: 'Account@123' },
    }), 200, 'accountant login for notifications');
    ok(await api('/api/notifications/reminders', { token: accountantLogin.token }), 403, 'accountant denied reminder list');
    ok(await api('/api/notifications/summary', { token: accountantLogin.token }), 403, 'accountant denied notification summary');
    ok(await api(`/api/notifications/reminders/${feeNotes[0]._id}/read`, {
      method: 'PATCH',
      token: accountantLogin.token,
      body: { isRead: true },
    }), 403, 'accountant denied marking reminder read');

    await mongoose.model('Invoice').updateOne({ _id: invoice._id }, {
      remainingAmount: 0,
      paidAmount: 3000,
      paymentStatus: 'Paid',
      invoiceStatus: 'Paid',
    });
    await mongoose.model('SalaryHistory').updateOne({ _id: salary._id }, {
      remainingAmount: 0,
      paidAmount: 50000,
      paymentStatus: 'Paid',
    });
    await processSchoolNotifications(state.school._id, now);

    const resolvedFees = await CategoryNotification.find({
      school: state.school._id,
      category: 'Student Fee Reminder',
      referenceId: String(invoice._id),
    });
    assert.ok(resolvedFees.length >= 1);
    assert.ok(resolvedFees.every((item) => item.status === 'Resolved'));
    assert.equal(resolvedFees.find((item) => String(item._id) === String(feeNotes[0]._id)).isRead, true);

    const resolvedSalaries = await CategoryNotification.find({
      school: state.school._id,
      category: 'Teacher Salary Reminder',
      referenceId: String(salary._id),
    });
    assert.ok(resolvedSalaries.length >= 1);
    assert.ok(resolvedSalaries.every((item) => item.status === 'Resolved'));
  });

  await t.test('Case 9: accountant role exists without a dedicated active dashboard', async () => {
    const created = await api('/api/users', {
      method: 'POST',
      token: state.adminToken,
      body: {
        role: 'accountant',
        name: 'Future Accountant',
        email: 'accountant@phase12.test',
        username: 'phaseaccountant',
        password: 'Account@123',
      },
    });
    ok(created, 201, 'create accountant account');

    const login = await api('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'phaseaccountant', password: 'Account@123' },
    });
    const data = ok(login, 200, 'accountant login');
    assert.equal(data.role, 'accountant');
    state.accountantToken = data.token;

    const adminOnly = await api('/api/students', { token: state.accountantToken });
    ok(adminOnly, 403, 'accountant denied school-admin endpoint');

    const appSource = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'App.jsx'), 'utf8');
    assert.doesNotMatch(appSource, /accountant-dashboard/i);
  });

  await t.test('Case 10: Super Admin and subscription pages are absent', async () => {
    const appSource = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'App.jsx'), 'utf8');
    assert.doesNotMatch(appSource, /superadmin|super-admin|subscription/i);

    const pagesDir = path.join(__dirname, '..', '..', 'frontend', 'src', 'pages');
    const pageNames = fs.readdirSync(pagesDir).filter((file) => file.endsWith('.jsx'));
    assert.equal(pageNames.some((file) => /superadmin|super-admin|subscription/i.test(file)), false);

    const token = require('jsonwebtoken').sign(
      { id: new mongoose.Types.ObjectId(), role: 'superadmin', accountType: 'user', tokenVersion: 0 },
      process.env.JWT_SECRET,
      { expiresIn: '1m' },
    );
    const denied = await api('/api/students', { token });
    ok(denied, 401, 'superadmin token rejected');
  });

  await t.test('Case 11: only the configured school can log in or use tokens', async () => {
    const second = await mongoose.model('School').create({
      schoolName: 'Second School',
      adminName: 'Second School',
      username: 'second school',
      password: 'Second@12345',
      role: 'school_admin',
      isPrimaryAdmin: true,
      isVerified: true,
      status: 'active',
    });

    const login = await api('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'Second School', password: 'Second@12345' },
    });
    ok(login, 401, 'second school login rejected');

    const otherUser = await mongoose.model('User').create({
      school: second._id,
      role: 'employee',
      name: 'Other School Employee',
      username: 'other school employee',
      password: 'Employee@12345',
      status: 'active',
    });
    const token = require('jsonwebtoken').sign(
      { id: otherUser._id, role: 'employee', accountType: 'user', tokenVersion: 0 },
      process.env.JWT_SECRET,
      { expiresIn: '1m' },
    );
    const denied = await api('/api/students', { token });
    ok(denied, 403, 'user from another school denied backend access');

    const stillWorks = await api('/api/students', { token: state.adminToken });
    ok(stillWorks, 200, 'configured school admin still works');
  });

  await t.test('Case 12: school logo uploads without email and appears in settings/session', async () => {
    const formData = new FormData();
    formData.append('schoolName', 'Phase 12 School');
    formData.append('adminName', 'Phase Admin');
    formData.append('username', 'phase 12 school');
    formData.append('email', '');
    formData.append('phone', '03000000009');
    formData.append('address', 'Phase Town');
    formData.append('logo', new Blob([Buffer.from('fake-png-bytes')], { type: 'image/png' }), 'logo.png');

    const saved = await api('/api/settings', {
      method: 'PUT',
      token: state.adminToken,
      formData,
    });
    ok(saved, 200, 'settings logo upload');
    assert.match(saved.data.logo, /^data:image\/png;base64,/);

    const reread = await api('/api/settings', { token: state.adminToken });
    ok(reread, 200, 'settings reread');
    assert.equal(reread.data.logo, saved.data.logo);

    const me = await api('/api/account/me', { token: state.adminToken });
    ok(me, 200, 'me after logo upload');
    assert.equal(me.data.school.logo, saved.data.logo);
  });
});
