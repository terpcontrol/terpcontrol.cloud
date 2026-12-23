import { SOCKET_ADDRESS_MAX_LEN, socketAddressOf } from '@fg2/shared-types/v1-schemas';

/**
 * The address a socket is paired by, as the app's field and the contract read
 * it alike (`shared-types/src/v1/socket-report.ts`).
 */

describe('the address of a smart socket', () => {
  it.each([
    ['192.168.1.50', '192.168.1.50'],
    [' 192.168.1.50 ', '192.168.1.50'],
    ['http://192.168.1.50/', '192.168.1.50'],
    ['HTTPS://tasmota-1234.local//', 'tasmota-1234.local'],
    ['192.168.1.50:8080', '192.168.1.50:8080'],
    ['plug', 'plug'],
    ['pump_1.fritz.box', 'pump_1.fritz.box'],
    ['pump.fritz.box.', 'pump.fritz.box'],
    ['http://pump.fritz.box.:8080/', 'pump.fritz.box:8080'],
  ])('reads %j as %j', (typed, address) => {
    expect(socketAddressOf(typed)).toBe(address);
  });

  it.each([
    '',
    'http://',
    '999.1.1.1',
    '192.168.1.300',
    '192.168.1',
    '192.168.1.50.1',
    '192.168.1.50:0',
    '192.168.1.50:99999',
    '192.168.1.50/cm?cmnd=Power',
    '10.0.0.9 with a space',
    '-plug',
    'plug..local',
    'plug..',
    '.',
    'fe80::1',
    'a'.repeat(SOCKET_ADDRESS_MAX_LEN + 1),
  ])('refuses %j', typed => {
    expect(socketAddressOf(typed)).toBeNull();
  });
});
