-- Second database for the pytest suite, so tests never touch your dev data.
-- PostgreSQL runs this once, when the data volume is first created.
CREATE DATABASE mr_test OWNER mr;
