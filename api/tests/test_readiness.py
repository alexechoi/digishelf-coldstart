from api import main

def test_readiness_checks_database_and_exposes_only_release_status(client,monkeypatch):
    monkeypatch.setenv('APP_RELEASE','commit-for-test')
    response=client.get('/ready')
    assert response.status_code==200
    assert response.json()=={'status':'ok','release':'commit-for-test'}
    assert response.headers['cache-control']=='no-store'

def test_readiness_fails_when_database_cannot_be_read(client,monkeypatch):
    def unavailable():raise RuntimeError('private database connection detail')
    monkeypatch.setattr(main,'get_db',unavailable)
    response=client.get('/ready')
    assert response.status_code==503
    assert response.json()=={'status':'unavailable'}
