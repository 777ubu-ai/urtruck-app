"""A partial public-registry response must not erase a known booking."""
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

os.environ.setdefault('CGR_IIN_SALT', 'synthetic-test-salt')
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from cgr import booking_service


class IncompletePollTest(unittest.IsolatedAsyncioTestCase):
    async def test_missing_from_first_page_does_not_change_or_notify(self):
        booking = {'id': 42, 'urtruck_user_id': 'synthetic-user', 'cgr_booking_number': 'TEST123', 'status': 'active', 'queue_position': 3}
        partial = {'found': False, 'bookings': [], 'search_state': 'not_found_partial', 'complete': False}
        with patch.object(booking_service.cgr_settings, 'feature_enabled', True), \
             patch.object(booking_service.cgr_dal, 'get_active_bookings', return_value=[booking]), \
             patch.object(booking_service, 'lookup_by_plate', new=AsyncMock(return_value=partial)), \
             patch.object(booking_service.cgr_dal, 'update_booking_status') as update, \
             patch.object(booking_service.cgr_dal, 'log_booking_poll') as log, \
             patch.object(booking_service, '_send_booking_change_push') as notify:
            result = await booking_service.poll_active()
        self.assertEqual(result['changed'], 0)
        update.assert_not_called()
        log.assert_not_called()
        notify.assert_not_called()


if __name__ == '__main__':
    unittest.main()
