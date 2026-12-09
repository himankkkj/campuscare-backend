import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseStudentId } from '../src/services/student-id.service.js';

test('reads batch and branch from a KLE Tech roll number', () => {
  assert.deepEqual(parseStudentId('01fe25bcs385@kletech.ac.in'), {
    batch: '2025-2029',
    branch: 'Computer Science',
  });
});

test('maps other known branch codes', () => {
  assert.equal(parseStudentId('01fe24bme012@kletech.ac.in').branch, 'Mechanical');
  assert.equal(parseStudentId('01fe23bec100@kletech.ac.in').batch, '2023-2027');
});

test('shows an unknown branch code as-is instead of failing', () => {
  assert.equal(parseStudentId('01fe25bxy001@kletech.ac.in').branch, 'XY');
});

test('returns null for staff and other email formats', () => {
  assert.equal(parseStudentId('principal@kletech.ac.in'), null);
  assert.equal(parseStudentId('someone@gmail.com'), null);
});
