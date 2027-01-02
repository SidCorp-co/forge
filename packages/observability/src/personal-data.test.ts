// ISS-2283 c52: a saved step excerpt passes `scrubPersonalData`, and a shop's run log names its
// customers: under a customer label, with a surname typed without its marks, and with a street
// address. Each leaked before; ordinary technical text must still pass through unchanged.

import { describe, expect, it } from 'vitest';
import { redactionCount, scrubPersonalData } from './personal-data.js';

const scrub = (text: string) => scrubPersonalData(text).text;

describe('a customer label names a person', () => {
  it.each([
    ['customer: Nguyen Van An', 'customer: [name]'],
    ['Customer: John Smith, order 4411', 'Customer: [name], order 4411'],
    ['customer_name=Jane Doe', 'customer_name=[name]'],
    ['khách hàng: Trần Thị Bích', 'khách hàng: [name]'],
    ['Khach hang: tran thi bich', 'Khach hang: [name]'],
    ['buyer: maria garcia; paid', 'buyer: [name]; paid'],
    ['người nhận: chị Lan', 'người nhận: [name]'],
    ['KH: anh Tuấn', 'KH: [name]'],
    ['client: Maria Garcia', 'client: [name]'],
    ['{"customer_name": "John Smith", "total": 120}', '{"customer_name": "[name]", "total": 120}'],
    ['{"customer":"maria garcia"}', '{"customer":"[name]"}'],
  ])('%s', (input, expected) => {
    expect(scrub(input)).toBe(expected);
  });

  it('leaves a program under an ambiguous label, and a count under any', () => {
    expect(scrub('client: undici, sender: queue-worker')).toBe('client: undici, sender: queue-worker');
    expect(scrub('khách: 3')).toBe('khách: 3');
  });
});

describe('a Vietnamese name typed without its marks', () => {
  it.each([
    ['order by Nguyen Van An shipped', 'order by [name] shipped'],
    ['TRAN THI BICH called', '[name] called'],
    ['Pham Minh', '[name]'],
    ['assigned to Le Van Tam today', 'assigned to [name] today'],
    ['Do Thi Lan, Vo Thanh Tung and Bui Quoc Huy', '[name], [name] and [name]'],
    ['Hoang Anh Build failed', '[name] Build failed'],
    ['Huynh Tan Phat, Phan Van Khai, Vu Duc Dam', '[name], [name], [name]'],
    ['Dang Thu Thao, Ho Ngoc Ha, Ngo Bao Chau, Duong Tu Minh, Ly Nha Ky', '[name], [name], [name], [name], [name]'],
  ])('%s', (input, expected) => {
    expect(scrub(input)).toBe(expected);
  });

  it.each([
    'Do Not Merge',
    'Do It Now',
    'Le Monde reported',
    'Ho Chi Minh City',
    'Dang Nhap failed',
    'Ly Do: timeout',
    'Tran alone',
    'Le Van',
    'Vo: 3 retries',
  ])('keeps %s', (input) => {
    expect(scrub(input)).toBe(input);
  });
});

describe('a street address', () => {
  it.each([
    ['giao tới số 12 đường Lê Lợi, phường Bến Nghé, Quận 1 trước 5h', 'giao tới [address] trước 5h'],
    ['Số 12 đường Lê Lợi', '[address]'],
    ['12 Nguyễn Trãi, Quận 1', '[address]'],
    ['ship 45/7 Nguyen Trai, Q.5, TP.HCM now', 'ship [address] now'],
    ['số nhà 8, ngõ 12 phố Huế, Hà Nội', '[address], Hà Nội'],
    ['12 ngõ 34 đường Láng', '[address]'],
    ['John Smith, 12 Main Street', '[name], [address]'],
    ['deliver to 221B Baker Street, London', 'deliver to [address], London'],
    ['1600 Pennsylvania Ave, Apt 4', '[address]'],
  ])('%s', (input, expected) => {
    expect(scrub(input)).toBe(expected);
  });

  it('counts each one as an address', () => {
    const out = scrubPersonalData('12 Main Street and số 3 đường Láng');
    expect(out.redactions.address).toBe(2);
    expect(redactionCount(out.redactions)).toBe(2);
  });
});

describe('ordinary technical text passes through unchanged', () => {
  it.each([
    'ISS-2283 c52 landed at 4738c9ad06 on dev',
    'packages/observability/src/personal-data.ts:scrubPersonalData',
    'const scrubAddresses = (text: string) => text.replace(ADDRESS_EN, mask);',
    'HTTP 500 at step Fetch Orders after 3 retries, 12 items left',
    'v0.4.0-dev.1207 served 12 requests in 30 seconds, p95 240ms',
    'Step 2 Send Email, then 3 errors, please retry',
    'node Shopify Get Orders: 12 Main Loop iterations',
    'The client connects to port 8080; 5 workers, queue depth 12',
    'Bước 3: kiểm tra đơn hàng số 12, quận ủy nhiệm',
    'Phân Tích số liệu, Hỗ Trợ khách, Đăng Nhập lỗi',
  ])('%s', (input) => {
    const out = scrubPersonalData(input);
    expect(out.text).toBe(input);
    expect(redactionCount(out.redactions)).toBe(0);
  });
});
