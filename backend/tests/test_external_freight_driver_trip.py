from services.external_freight_classifier import classify_message


def test_search_for_driver_for_trip_is_a_cargo_request():
    result = classify_message('Ищу водителя на рейс Алматы → Бишкек')
    assert (result['kind'], result['status']) == ('cargo', 'active')


def test_search_for_driver_for_permanent_work_is_not_a_cargo_request():
    result = classify_message('Ищу водителя на постоянную работу')
    assert result['status'] != 'active'
