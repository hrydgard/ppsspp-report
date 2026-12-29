-- TODO: Upgrade/install?

CREATE TABLE versions (
	id_version int(10) unsigned NOT NULL auto_increment,
	value int(10) unsigned NOT NULL DEFAULT 0 COMMENT 'Numeric value of the version, may have duplicates.',
	title varchar(32) CHARACTER SET latin1 NOT NULL,
	PRIMARY KEY (id_version),
	KEY value (id_version, value),
	UNIQUE KEY title (title)
) ENGINE=MyISAM DEFAULT CHARSET=utf8;

CREATE TABLE games (
	id_game char(14) CHARACTER SET latin1 NOT NULL COMMENT 'Without hyphen.',
	title varchar(255) NOT NULL DEFAULT '',
	PRIMARY KEY (id_game)
) ENGINE=MyISAM DEFAULT CHARSET=utf8;

CREATE TABLE report_message_kinds (
	id_msg_kind int(10) unsigned NOT NULL auto_increment,
	message varchar(1024) NOT NULL DEFAULT '',
	hash binary(20) NOT NULL,
	PRIMARY KEY (id_msg_kind),
	KEY hash (hash)
) ENGINE=MyISAM DEFAULT CHARSET=utf8;

CREATE TABLE report_messages (
	id_msg int(10) unsigned NOT NULL auto_increment,
	id_msg_kind int(10) unsigned NOT NULL,
	id_game char(14) CHARACTER SET latin1 NOT NULL COMMENT 'Without hyphen.',
	formatted_message varchar(4096) NOT NULL DEFAULT '',
	formatted_hash binary(20) NOT NULL,
	PRIMARY KEY (id_msg),
	UNIQUE KEY `id_msg_kind-id_game-formatted_hash` (id_msg_kind, id_game, formatted_hash)
) ENGINE=MyISAM DEFAULT CHARSET=utf8;

CREATE TABLE report_message_versions (
	id_msg int(10) unsigned NOT NULL,
	id_version int(10) unsigned NOT NULL,
	first_report datetime NOT NULL,
	latest_report datetime NOT NULL,
	hits smallint(5) unsigned NOT NULL DEFAULT 1,
	PRIMARY KEY (id_msg, id_version),
	KEY `id_version-latest_report` (id_version, latest_report)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;


ALTER TABLE report_messages
CHANGE COLUMN formatted_message formatted_message varchar(4096) NOT NULL DEFAULT '';


CREATE TABLE gpus (
	id_gpu mediumint(8) unsigned NOT NULL auto_increment,
	short_desc varchar(96) NOT NULL DEFAULT '',
	long_desc varchar(16384) NOT NULL DEFAULT '',
	hash binary(20) NOT NULL,
	PRIMARY KEY (id_gpu),
	KEY hash (hash)
) ENGINE=MyISAM DEFAULT CHARSET=utf8;

CREATE TABLE cpus (
	id_cpu mediumint(8) unsigned NOT NULL auto_increment,
	summary varchar(1024) NOT NULL DEFAULT '',
	hash binary(20) NOT NULL,
	PRIMARY KEY (id_cpu),
	KEY hash (hash)
) ENGINE=MyISAM DEFAULT CHARSET=utf8;

CREATE TABLE platforms (
	id_platform mediumint(8) unsigned NOT NULL auto_increment,
	title varchar(32) CHARACTER SET latin1 NOT NULL,
	PRIMARY KEY (id_platform),
	UNIQUE KEY title (title)
) ENGINE=MyISAM DEFAULT CHARSET=utf8;


CREATE TABLE report_message_gpus (
	id_msg int(10) unsigned NOT NULL,
	id_gpu mediumint(8) unsigned NOT NULL,
	first_report datetime NOT NULL,
	latest_report datetime NOT NULL,
	hits smallint(5) unsigned NOT NULL DEFAULT 1,
	PRIMARY KEY (id_msg, id_gpu),
	KEY `id_gpu-latest_report` (id_gpu, latest_report)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

CREATE TABLE report_message_cpus (
	id_msg int(10) unsigned NOT NULL,
	id_cpu mediumint(8) unsigned NOT NULL,
	first_report datetime NOT NULL,
	latest_report datetime NOT NULL,
	hits smallint(5) unsigned NOT NULL DEFAULT 1,
	PRIMARY KEY (id_msg, id_cpu),
	KEY `id_cpu-latest_report` (id_cpu, latest_report)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

CREATE TABLE report_message_platforms (
	id_msg int(10) unsigned NOT NULL,
	id_platform mediumint(8) unsigned NOT NULL,
	first_report datetime NOT NULL,
	latest_report datetime NOT NULL,
	hits smallint(5) unsigned NOT NULL DEFAULT 1,
	PRIMARY KEY (id_msg, id_platform),
	KEY `id_platform-latest_report` (id_platform, latest_report)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;


ALTER TABLE report_messages
ADD COLUMN status enum('new', 'resolved', 'reoccurring') NOT NULL DEFAULT 'new',
ADD COLUMN resolved_version_value int(10) unsigned NOT NULL DEFAULT 0,
ADD INDEX status (status);


ALTER TABLE games
CHANGE COLUMN id_game id_game char(18) CHARACTER SET latin1 NOT NULL COMMENT 'Without hyphen.';

ALTER TABLE report_messages
CHANGE COLUMN id_game id_game char(18) CHARACTER SET latin1 NOT NULL COMMENT 'Without hyphen.';

ALTER TABLE versions
ADD INDEX `title-id_version` (title, id_version);


delimiter //
CREATE PROCEDURE resolve_message_kind (
	a_id_msg_kind int(10) unsigned,
	a_version_value int(10) unsigned
)
BEGIN
	IF a_version_value = 0 THEN
		SET a_version_value = (
			SELECT MAX(value)
			FROM versions
		);
	END IF;

	UPDATE report_messages
	SET status = 'resolved',
		resolved_version_value = a_version_value
	WHERE status IN ('new', 'reoccurring')
		AND (resolved_version_value <= a_version_value OR status = 'new')
		AND id_msg_kind = a_id_msg_kind;
END//

CREATE PROCEDURE resolve_message_id (
	a_id_msg int(10) unsigned,
	a_version_value int(10) unsigned
)
BEGIN
	IF a_version_value = 0 THEN
		SET a_version_value = (
			SELECT MAX(value)
			FROM versions
		);
	END IF;

	UPDATE report_messages
	SET status = 'resolved',
		resolved_version_value = a_version_value
	WHERE status IN ('new', 'reoccurring')
		AND (resolved_version_value <= a_version_value OR status = 'new')
		AND id_msg = a_id_msg;
END//

CREATE PROCEDURE resolve_message_formatted (
	a_id_msg_kind int(10) unsigned,
	a_formatted_message varchar(4096),
	a_version_value int(10) unsigned
)
BEGIN
	IF a_version_value = 0 THEN
		SET a_version_value = (
			SELECT MAX(value)
			FROM versions
		);
	END IF;

	UPDATE report_messages
	SET status = 'resolved',
		resolved_version_value = a_version_value
	WHERE status IN ('new', 'reoccurring')
		AND (resolved_version_value <= a_version_value OR status = 'new')
		AND id_msg_kind = a_id_msg_kind
		AND formatted_hash = UNHEX(SHA1(a_formatted_message))
		AND formatted_message = a_formatted_message;
END//

CREATE FUNCTION fetch_cpu_ (
	a_summary varchar(1024),
	a_hash binary(20)
) RETURNS mediumint(8) unsigned READS SQL DATA
BEGIN
	RETURN (
		SELECT id_cpu
		FROM cpus
		WHERE summary = a_summary
			AND hash = a_hash
		LIMIT 1
	);
END//

CREATE PROCEDURE create_cpu (
	a_summary varchar(1024)
)
BEGIN
	DECLARE v_id_cpu mediumint(8) unsigned;
	DECLARE v_hash binary(20) DEFAULT UNHEX(SHA1(a_summary));

	SET v_id_cpu = fetch_cpu_(a_summary, v_hash);

	IF v_id_cpu IS NULL THEN
		INSERT IGNORE INTO cpus
			(summary, hash)
		VALUES (a_summary, v_hash);

		-- Re-select in case someone else inserted.
		SET v_id_cpu = fetch_cpu_(a_summary, v_hash);
	END IF;

	SELECT v_id_cpu;
END//

CREATE FUNCTION fetch_platform_ (
	a_title varchar(32)
) RETURNS mediumint(8) unsigned READS SQL DATA
BEGIN
	RETURN (
		SELECT id_platform
		FROM platforms
		WHERE title = a_title
		LIMIT 1
	);
END//

CREATE PROCEDURE create_platform (
	a_title varchar(32) CHARACTER SET latin1
)
BEGIN
	DECLARE v_id_platform mediumint(8) unsigned;

	SET v_id_platform = fetch_platform_(a_title);
	IF v_id_platform IS NULL THEN
		INSERT IGNORE INTO platforms
			(title)
		VALUES (a_title);

		-- Re-select in case someone else inserted.
		SET v_id_platform = fetch_platform_(a_title);
	END IF;

	SELECT v_id_platform;
END//

CREATE FUNCTION fetch_gpu_ (
	a_short_desc varchar(96),
	a_long_desc varchar(16384),
	a_hash binary(20)
) RETURNS mediumint(8) unsigned READS SQL DATA
BEGIN
	RETURN (
		SELECT id_gpu
		FROM gpus
		WHERE short_desc = a_short_desc
			AND long_desc = a_long_desc
			AND hash = a_hash
		LIMIT 1
	);
END//

CREATE PROCEDURE create_gpu (
	a_short_desc varchar(96),
	a_long_desc varchar(16384),
	a_nickname varchar(128)
)
BEGIN
	DECLARE v_id_gpu mediumint(8) unsigned;
	DECLARE v_hash binary(20) DEFAULT UNHEX(SHA1(CONCAT(a_short_desc, a_long_desc)));

	SET v_id_gpu = fetch_gpu_(a_short_desc, a_long_desc, v_hash);
	IF v_id_gpu IS NULL THEN
		INSERT IGNORE INTO gpus
			(short_desc, long_desc, nickname, hash)
		VALUES (a_short_desc, a_long_desc, a_nickname, v_hash);

		-- Re-select in case someone else inserted.
		SET v_id_gpu = fetch_gpu_(a_short_desc, a_long_desc, v_hash);
	END IF;

	SELECT v_id_gpu;
END//

CREATE PROCEDURE create_report_message (
	a_id_msg_kind int(10) unsigned,
	a_id_game char(18) CHARACTER SET latin1,
	a_formatted_message varchar(4096),
	a_id_version int(10) unsigned
)
BEGIN
	DECLARE v_id_msg int(10) unsigned;
	DECLARE v_status enum('new', 'resolved', 'reoccurring');
	DECLARE v_formatted_hash binary(20) DEFAULT UNHEX(SHA1(a_formatted_message));

	DECLARE v_version_value int(10) unsigned;
	DECLARE v_resolved_value int(10) unsigned;

	SELECT id_msg, status
	INTO v_id_msg, v_status
	FROM report_messages
	WHERE id_msg_kind = a_id_msg_kind
		AND id_game = a_id_game
		AND formatted_hash = v_formatted_hash
		AND formatted_message = a_formatted_message
	LIMIT 1;

	IF v_status = 'resolved' THEN
		-- Oh well, guess it's happening again... unless this is an older version.
		SET v_version_value = (
			SELECT value
			FROM versions
			WHERE id_version = a_id_version
			LIMIT 1
		);
		SET v_resolved_value = (
			SELECT resolved_version_value
			FROM report_messages
			WHERE id_msg = v_id_msg
			LIMIT 1
		);

		IF v_version_value >= v_resolved_value THEN
			UPDATE report_messages
			SET status = 'reoccurring'
			WHERE id_msg = v_id_msg
				AND resolved_version_value < v_version_value
			LIMIT 1;
		END IF;
	ELSEIF v_id_msg IS NULL THEN
		INSERT IGNORE INTO report_messages
			(id_msg_kind, id_game, formatted_hash, formatted_message)
		VALUES (a_id_msg_kind, a_id_game, v_formatted_hash, a_formatted_message);

		SET v_id_msg = (
			SELECT id_msg
			FROM report_messages
			WHERE id_msg_kind = a_id_msg_kind
				AND id_game = a_id_game
				AND formatted_hash = v_formatted_hash
				AND formatted_message = a_formatted_message
			LIMIT 1
		);
	END IF;

	SELECT v_id_msg;
END//

CREATE FUNCTION fetch_report_message_kind_ (
	a_message varchar(1024),
	a_hash binary(20)
) RETURNS int(10) unsigned READS SQL DATA
BEGIN
	RETURN (
		SELECT id_msg_kind
		FROM report_message_kinds
		WHERE hash = a_hash
			AND message = a_message
		ORDER BY id_msg_kind ASC
		LIMIT 1
	);
END//

CREATE PROCEDURE create_report_message_kind (
	a_message varchar(1024)
)
BEGIN
	DECLARE v_id_msg_kind int(10) unsigned;
	DECLARE v_hash binary(20) DEFAULT UNHEX(SHA1(a_message));

	SET v_id_msg_kind = fetch_report_message_kind_(a_message, v_hash);
	IF v_id_msg_kind IS NULL THEN
		-- Unfortunately, this could create duplicates.
		-- We'll always get the same (lowest id) anyway, though.
		-- Can just clean them up later, rather than taking a hit for a transaction.
		INSERT IGNORE INTO report_message_kinds
			(message, hash)
		VALUES (a_message, v_hash);

		-- Re-select in case someone else inserted.
		SET v_id_msg_kind = fetch_report_message_kind_(a_message, v_hash);
	END IF;

	SELECT v_id_msg_kind;
END//

CREATE FUNCTION fetch_game_exists_ (
	a_id_game char(18) CHARACTER SET latin1
) RETURNS tinyint(1) READS SQL DATA
BEGIN
	RETURN EXISTS (
		SELECT id_game
		FROM games
		WHERE id_game = a_id_game
		LIMIT 1
	);
END//

CREATE PROCEDURE create_game (
	a_id_game char(18) CHARACTER SET latin1,
	a_title varchar(255)
)
BEGIN
	DECLARE v_exists tinyint(1);
	SET v_exists = fetch_game_exists_(a_id_game);
	IF v_exists = 0 THEN
		INSERT IGNORE INTO games
			(id_game, title)
		VALUES (a_id_game, a_title);
	END IF;

	SELECT a_id_game;
END//

CREATE FUNCTION fetch_version_ (
	a_title varchar(32)
) RETURNS int(10) unsigned READS SQL DATA
BEGIN
	RETURN (
		SELECT id_version
		FROM versions
		WHERE title = a_title
		LIMIT 1
	);
END//

CREATE PROCEDURE create_version (
	a_title varchar(32),
	a_value int(10) unsigned
)
BEGIN
	DECLARE v_id_version int(10) unsigned;

	SET v_id_version = fetch_version_(a_title);
	IF v_id_version IS NULL THEN
		INSERT IGNORE INTO versions
			(title, value)
		VALUES (a_title, a_value);

		-- Re-select in case someone else inserted.
		SET v_id_version = fetch_version_(a_title);
	END IF;

	SELECT v_id_version;
END//

delimiter ;


ALTER TABLE report_messages
ADD INDEX id_game (id_game);


delimiter //

CREATE PROCEDURE report_message_hit (
	a_id_msg int(10) unsigned,
	a_id_version int(10) unsigned,
	a_id_gpu mediumint(8) unsigned,
	a_id_cpu mediumint(8) unsigned,
	a_id_platform mediumint(8) unsigned,
	a_id_config int(10) unsigned
)
BEGIN
	INSERT INTO report_message_versions
		(id_msg, id_version, first_report, latest_report)
	VALUES (a_id_msg, a_id_version, NOW(), NOW())
		ON DUPLICATE KEY UPDATE
			latest_report = NOW(),
			hits = hits + 1;

	INSERT INTO report_message_gpus
		(id_msg, id_gpu, first_report, latest_report)
	VALUES (a_id_msg, a_id_gpu, NOW(), NOW())
		ON DUPLICATE KEY UPDATE
			latest_report = NOW(),
			hits = hits + 1;

	INSERT INTO report_message_cpus
		(id_msg, id_cpu, first_report, latest_report)
	VALUES (a_id_msg, a_id_cpu, NOW(), NOW())
		ON DUPLICATE KEY UPDATE
			latest_report = NOW(),
			hits = hits + 1;

	INSERT INTO report_message_platforms
		(id_msg, id_platform, first_report, latest_report)
	VALUES (a_id_msg, a_id_platform, NOW(), NOW())
		ON DUPLICATE KEY UPDATE
			latest_report = NOW(),
			hits = hits + 1;

	INSERT INTO report_message_configs
		(id_msg, id_config, first_report, latest_report)
	VALUES (a_id_msg, a_id_config, NOW(), NOW())
		ON DUPLICATE KEY UPDATE
			latest_report = NOW(),
			hits = hits + 1;
END//

delimiter ;


ALTER TABLE versions
ADD INDEX `value-id_version` (value, id_version);

delimiter //
CREATE PROCEDURE resolve_message_kind_before (
	a_id_msg_kind int(10) unsigned,
	a_version_value int(10) unsigned
)
BEGIN
	UPDATE report_messages
	SET status = 'resolved',
		resolved_version_value = a_version_value
	WHERE status IN ('new', 'reoccurring')
		AND (resolved_version_value <= a_version_value OR status = 'new')
		AND id_msg_kind = a_id_msg_kind
		AND id_msg NOT IN (
				SELECT id_msg
				FROM report_message_versions
					NATURAL JOIN versions
				WHERE value > a_version_value
			);
END//

delimiter ;


CREATE TABLE settings (
	min_version_value int(10) unsigned NOT NULL DEFAULT 0
) ENGINE=MyISAM DEFAULT CHARSET=utf8;

INSERT INTO settings
	(min_version_value)
VALUES (0);


CREATE TABLE configs (
	id_config int(10) unsigned NOT NULL auto_increment,
	first_report datetime NOT NULL,
	hash binary(20) NOT NULL,
	PRIMARY KEY (id_config),
	UNIQUE KEY (hash)
) ENGINE=MyISAM DEFAULT CHARSET=utf8;

CREATE TABLE config_settings (
	id_config_setting mediumint(8) unsigned NOT NULL auto_increment,
	title varchar(64) CHARACTER SET latin1 NOT NULL,
	PRIMARY KEY (id_config_setting),
	UNIQUE KEY (title)
) ENGINE=MyISAM DEFAULT CHARSET=utf8;

CREATE TABLE config_values (
	id_config int(10) unsigned NOT NULL,
	id_config_setting mediumint(8) unsigned NOT NULL,
	value varchar(255) CHARACTER SET latin1 NOT NULL,
	PRIMARY KEY (id_config, id_config_setting)
) ENGINE=MyISAM DEFAULT CHARSET=utf8;

CREATE TABLE report_message_configs (
	id_msg int(10) unsigned NOT NULL,
	id_config int(10) unsigned NOT NULL,
	first_report datetime NOT NULL,
	latest_report datetime NOT NULL,
	hits smallint(5) unsigned NOT NULL DEFAULT 1,
	PRIMARY KEY (id_msg, id_config),
	KEY `id_config-latest_report` (id_config, latest_report)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

delimiter //
CREATE FUNCTION fetch_config_ (
	a_hash binary(20)
) RETURNS int(10) unsigned READS SQL DATA
BEGIN
	RETURN (
		SELECT id_config
		FROM configs
		WHERE hash = a_hash
		LIMIT 1
	);
END//

CREATE FUNCTION fetch_config_setting_ (
	a_key varchar(64) CHARACTER SET latin1
) RETURNS mediumint(8) unsigned READS SQL DATA
BEGIN
	RETURN (
		SELECT id_config_setting
		FROM config_settings
		WHERE title = a_key
		LIMIT 1
	);
END//

CREATE PROCEDURE create_config (
	a_settings varchar(4095)
)
BEGIN
	DECLARE v_id_config int(10) unsigned;
	DECLARE v_hash binary(20) DEFAULT UNHEX(SHA1(a_settings));

	SET v_id_config = fetch_config_(v_hash);
	IF v_id_config IS NULL THEN
		INSERT IGNORE INTO configs
			(hash, first_report)
		VALUES (v_hash, NOW());

		-- Re-select in case someone else inserted.
		SET v_id_config = fetch_config_(v_hash);
	END IF;

	SELECT v_id_config;
END//

CREATE PROCEDURE set_config_value (
	a_id_config int(10) unsigned,
	a_key varchar(64) CHARACTER SET latin1,
	a_value varchar(255) CHARACTER SET latin1
)
BEGIN
	DECLARE v_id_config_setting mediumint(8) unsigned;

	SET v_id_config_setting = fetch_config_setting_(a_key);
	IF v_id_config_setting IS NULL THEN
		INSERT IGNORE INTO config_settings
			(title)
		VALUES (a_key);

		-- Re-select in case someone else inserted.
		SET v_id_config_setting = fetch_config_setting_(a_key);
	END IF;

	INSERT IGNORE INTO config_values
		(id_config, id_config_setting, value)
	VALUES (a_id_config, v_id_config_setting, a_value);

	SELECT v_id_config_setting;
END//
delimiter ;


CREATE TABLE genres (
	id_genre tinyint(3) unsigned NOT NULL auto_increment,
	title varchar(255) NOT NULL DEFAULT '',
	PRIMARY KEY (id_genre)
) ENGINE=MyISAM DEFAULT CHARSET=utf8;

CREATE TABLE game_genres (
	id_game char(14) CHARACTER SET latin1 NOT NULL COMMENT 'Without hyphen.',
	id_genre tinyint(3) unsigned NOT NULL,
	hits smallint(5) unsigned NOT NULL DEFAULT 1,
	PRIMARY KEY (id_game, id_genre)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

CREATE TABLE compat_ratings (
	id_compat_rating tinyint(3) unsigned NOT NULL,
	title varchar(255) NOT NULL DEFAULT '',
	identifier varchar(32) CHARACTER SET latin1 NOT NULL DEFAULT '',
	PRIMARY KEY (id_compat_rating)
) ENGINE=MyISAM DEFAULT CHARSET=utf8;

INSERT INTO compat_ratings
	(id_compat_rating, title, identifier)
VALUES (1, 'Perfect', 'perfect'),
	(2, 'Playable', 'playable'),
	(3, 'Ingame', 'ingame'),
	(4, 'Menu/Intro', 'menu'),
	(5, 'Doesn''t Boot', 'none');

CREATE TABLE report_compatibility (
	id_compat int(10) unsigned NOT NULL auto_increment,
	id_compat_rating tinyint(3) unsigned NOT NULL,
	id_game char(14) CHARACTER SET latin1 NOT NULL COMMENT 'Without hyphen.',
	id_version int(10) unsigned NOT NULL,
	id_platform mediumint(8) unsigned NOT NULL,
	id_gpu mediumint(8) unsigned NOT NULL,
	id_cpu mediumint(8) unsigned NOT NULL,
	id_config int(10) unsigned NOT NULL,
	latest_report datetime NOT NULL,
	graphics_stars tinyint(3) unsigned NOT NULL DEFAULT 0,
	speed_stars tinyint(3) unsigned NOT NULL DEFAULT 0,
	gameplay_stars tinyint(3) unsigned NOT NULL DEFAULT 0,
	PRIMARY KEY (id_compat),
	KEY (id_game, latest_report)
) ENGINE=MyISAM DEFAULT CHARSET=utf8;

CREATE TABLE compatibility (
	id_game char(14) CHARACTER SET latin1 NOT NULL COMMENT 'Without hyphen.',
	id_compat_rating tinyint(3) unsigned NOT NULL,
	id_genre tinyint(3) unsigned NOT NULL,
	latest_report datetime NOT NULL,
	overall_stars tinyint(3) unsigned NOT NULL DEFAULT 0,
	graphics_stars tinyint(3) unsigned NOT NULL DEFAULT 0,
	speed_stars tinyint(3) unsigned NOT NULL DEFAULT 0,
	gameplay_stars tinyint(3) unsigned NOT NULL DEFAULT 0,
	PRIMARY KEY (id_game),
	KEY (id_genre),
	KEY (id_compat_rating),
	KEY (overall_stars)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

delimiter //
CREATE PROCEDURE report_compat_hit (
	a_id_compat_rating tinyint(3) unsigned,
	a_id_game char(18) CHARACTER SET latin1,
	a_id_version int(10) unsigned,
	a_id_gpu mediumint(8) unsigned,
	a_id_cpu mediumint(8) unsigned,
	a_id_platform mediumint(8) unsigned,
	a_id_config int(10) unsigned,
	a_id_genre tinyint(3) unsigned,
	a_graphics_stars tinyint(3) unsigned,
	a_speed_stars tinyint(3) unsigned,
	a_gameplay_stars tinyint(3) unsigned
)
BEGIN
	DECLARE v_overall_stars tinyint(3) unsigned;

	INSERT INTO report_compatibility
		(id_compat_rating, id_game, id_version, id_platform, id_gpu, id_cpu, id_config,
		latest_report, graphics_stars, speed_stars, gameplay_stars)
	VALUES (a_id_compat_rating, a_id_game, a_id_version, a_id_platform, a_id_gpu, a_id_cpu, a_id_config,
		NOW(), a_graphics_stars, a_speed_stars, a_gameplay_stars);

	IF a_id_genre != 0 THEN
		INSERT INTO game_genres
			(id_game, id_genre)
		VALUES (a_id_game, a_id_genre)
			ON DUPLICATE KEY UPDATE
				hits = hits + 1;
	END IF;

	SET v_overall_stars = (a_graphics_stars + a_speed_stars + a_gameplay_stars) / 3;

	-- Now we need to update the compatibility average.
	-- For now, replace.  Smarter later, genre later.
	INSERT IGNORE INTO compatibility
		(id_game, id_compat_rating, id_genre, latest_report, overall_stars, graphics_stars, speed_stars, gameplay_stars)
	VALUES (a_id_game, a_id_compat_rating, a_id_genre, NOW(), v_overall_stars, a_graphics_stars, a_speed_stars, a_gameplay_stars)
		ON DUPLICATE KEY UPDATE
			id_compat_rating = VALUES(id_compat_rating),
			id_genre = IF(a_id_genre = 0, id_genre, VALUES(id_genre)),
			latest_report = VALUES(latest_report),
			overall_stars = VALUES(overall_stars),
			graphics_stars = VALUES(graphics_stars),
			speed_stars = VALUES(speed_stars),
			gameplay_stars = VALUES(gameplay_stars);
END//
delimiter ;


ALTER TABLE report_message_versions
ADD INDEX `id_version-id_msg` (id_version, id_msg);

ALTER TABLE report_message_versions
ENGINE=InnoDB;


ALTER TABLE gpus
ADD COLUMN nickname varchar(128) NOT NULL DEFAULT '';


CREATE TABLE gpu_extensions (
  id_gpu_ext mediumint(8) unsigned NOT NULL AUTO_INCREMENT,
  name varchar(128) NOT NULL DEFAULT '',
  PRIMARY KEY (id_gpu_ext),
  UNIQUE (name)
) ENGINE=MyISAM;

CREATE TABLE gpu_extension_map (
  id_gpu mediumint(8) unsigned NOT NULL,
  id_gpu_ext mediumint(8) unsigned NOT NULL,
  PRIMARY KEY (id_gpu, id_gpu_ext)
) ENGINE=MyISAM;


delimiter //
DROP PROCEDURE IF EXISTS create_gpu//
CREATE PROCEDURE create_gpu (
	a_short_desc varchar(96),
	a_long_desc varchar(16384),
	a_nickname varchar(128)
)
BEGIN
	DECLARE existed tinyint(1) unsigned DEFAULT 1;
	DECLARE v_id_gpu mediumint(8) unsigned;
	DECLARE v_hash binary(20) DEFAULT UNHEX(SHA1(CONCAT(a_short_desc, a_long_desc)));

	SET v_id_gpu = fetch_gpu_(a_short_desc, a_long_desc, v_hash);
	IF v_id_gpu IS NULL THEN
		INSERT IGNORE INTO gpus
			(short_desc, long_desc, nickname, hash)
		VALUES (a_short_desc, a_long_desc, a_nickname, v_hash);

		-- Re-select in case someone else inserted.
		SET v_id_gpu = fetch_gpu_(a_short_desc, a_long_desc, v_hash);
		SET existed = 0;
	END IF;

	SELECT v_id_gpu, existed;
END//

CREATE FUNCTION fetch_gpu_ext_ (
	a_name varchar(128)
) RETURNS mediumint(8) unsigned READS SQL DATA
BEGIN
	RETURN (
		SELECT id_gpu_ext
		FROM gpu_extensions
		WHERE name = a_name
		LIMIT 1
	);
END//

CREATE PROCEDURE create_gpu_extension (
	a_id_gpu mediumint(8) unsigned,
	a_name varchar(128)
)
BEGIN
	DECLARE v_id_gpu_ext mediumint(8) unsigned;

	SET v_id_gpu_ext = fetch_gpu_ext_(a_name);
	IF v_id_gpu_ext IS NULL THEN
		INSERT IGNORE INTO gpu_extensions
			(name)
		VALUES (a_name);

		-- Re-select in case someone else inserted.
		SET v_id_gpu_ext = fetch_gpu_ext_(a_name);
	END IF;

	INSERT INTO gpu_extension_map
		(id_gpu, id_gpu_ext)
	VALUES (a_id_gpu, v_id_gpu_ext);

	SELECT v_id_gpu_ext;
END//
delimiter ;


delimiter //
CREATE PROCEDURE update_compat (
	a_id_game char(18) CHARACTER SET latin1,
	a_id_genre tinyint(3) unsigned
)
BEGIN
	-- Smarter later, genre later.
	INSERT IGNORE INTO compatibility
		(id_game, id_genre, latest_report, graphics_stars, speed_stars, gameplay_stars, overall_stars, id_compat_rating)
	SELECT
		id_game, a_id_genre, MAX(latest_report) AS latest_report, AVG(graphics_stars), AVG(speed_stars), AVG(gameplay_stars),
		(AVG(graphics_stars) + AVG(speed_stars) + AVG(gameplay_stars)) / 3 AS overall_stars,
		(
			SELECT id_compat_rating
			FROM report_compatibility
			WHERE id_game = a_id_game
			GROUP BY id_compat_rating
			ORDER BY COUNT(id_compat_rating) DESC
			LIMIT 1
		) AS id_compat_rating
	FROM report_compatibility
	WHERE id_game = a_id_game
		ON DUPLICATE KEY UPDATE
			id_compat_rating = VALUES(id_compat_rating),
			id_genre = IF(a_id_genre = 0, id_genre, VALUES(id_genre)),
			latest_report = VALUES(latest_report),
			overall_stars = VALUES(overall_stars),
			graphics_stars = VALUES(graphics_stars),
			speed_stars = VALUES(speed_stars),
			gameplay_stars = VALUES(gameplay_stars);
END//

DROP PROCEDURE report_compat_hit//
CREATE PROCEDURE report_compat_hit (
	a_id_compat_rating tinyint(3) unsigned,
	a_id_game char(18) CHARACTER SET latin1,
	a_id_version int(10) unsigned,
	a_id_gpu mediumint(8) unsigned,
	a_id_cpu mediumint(8) unsigned,
	a_id_platform mediumint(8) unsigned,
	a_id_config int(10) unsigned,
	a_id_genre tinyint(3) unsigned,
	a_graphics_stars tinyint(3) unsigned,
	a_speed_stars tinyint(3) unsigned,
	a_gameplay_stars tinyint(3) unsigned
)
BEGIN
	INSERT INTO report_compatibility
		(id_compat_rating, id_game, id_version, id_platform, id_gpu, id_cpu, id_config,
		latest_report, graphics_stars, speed_stars, gameplay_stars)
	VALUES (a_id_compat_rating, a_id_game, a_id_version, a_id_platform, a_id_gpu, a_id_cpu, a_id_config,
		NOW(), a_graphics_stars, a_speed_stars, a_gameplay_stars);

	IF a_id_genre != 0 THEN
		INSERT INTO game_genres
			(id_game, id_genre)
		VALUES (a_id_game, a_id_genre)
			ON DUPLICATE KEY UPDATE
				hits = hits + 1;
	END IF;

	-- Now we need to update the compatibility average.
	CALL update_compat(a_id_game, a_id_genre);
END//
delimiter ;


ALTER TABLE settings
ADD COLUMN blocked_version_strings text CHARACTER SET latin1 NOT NULL DEFAULT '';


delimiter //
DROP PROCEDURE report_compat_hit//
CREATE PROCEDURE report_compat_hit (
	OUT a_id_compat int(10) unsigned,
	a_id_compat_rating tinyint(3) unsigned,
	a_id_game char(18) CHARACTER SET latin1,
	a_id_version int(10) unsigned,
	a_id_gpu mediumint(8) unsigned,
	a_id_cpu mediumint(8) unsigned,
	a_id_platform mediumint(8) unsigned,
	a_id_config int(10) unsigned,
	a_id_genre tinyint(3) unsigned,
	a_graphics_stars tinyint(3) unsigned,
	a_speed_stars tinyint(3) unsigned,
	a_gameplay_stars tinyint(3) unsigned
)
BEGIN
	INSERT INTO report_compatibility
		(id_compat_rating, id_game, id_version, id_platform, id_gpu, id_cpu, id_config,
		latest_report, graphics_stars, speed_stars, gameplay_stars)
	VALUES (a_id_compat_rating, a_id_game, a_id_version, a_id_platform, a_id_gpu, a_id_cpu, a_id_config,
		NOW(), a_graphics_stars, a_speed_stars, a_gameplay_stars);

    SELECT LAST_INSERT_ID() INTO a_id_compat;

	IF a_id_genre != 0 THEN
		INSERT INTO game_genres
			(id_game, id_genre)
		VALUES (a_id_game, a_id_genre)
			ON DUPLICATE KEY UPDATE
				hits = hits + 1;
	END IF;

	-- Now we need to update the compatibility average.
	CALL update_compat(a_id_game, a_id_genre);
END//
delimiter ;


ALTER TABLE games
ADD COLUMN verified_title tinyint(1) unsigned NOT NULL DEFAULT 0;

delimiter //
DROP PROCEDURE IF EXISTS update_compat//
CREATE PROCEDURE update_compat (
	a_id_game char(18) CHARACTER SET latin1,
	a_id_genre tinyint(3) unsigned
)
BEGIN
	DECLARE v_id_compat_rating tinyint(3) unsigned;

	DROP TEMPORARY TABLE IF EXISTS unique_compatibility;
	CREATE TEMPORARY TABLE unique_compatibility
	SELECT
		id_game, MAX(latest_report) AS latest_report, MIN(id_compat_rating) AS id_compat_rating,
		MAX(graphics_stars) AS graphics_stars, MAX(speed_stars) AS speed_stars, MAX(gameplay_stars) AS gameplay_stars
	FROM report_compatibility
	GROUP BY id_game, id_version, id_platform, id_gpu, id_cpu, id_config;

	SET v_id_compat_rating = (
		SELECT id_compat_rating
		FROM unique_compatibility
		WHERE id_game = a_id_game
		GROUP BY id_compat_rating
		ORDER BY COUNT(id_compat_rating) DESC, id_compat_rating ASC
		LIMIT 1
	);

	-- Smarter later, genre later.
	INSERT IGNORE INTO compatibility
		(id_game, id_genre, latest_report, graphics_stars, speed_stars, gameplay_stars, overall_stars, id_compat_rating)
	SELECT
		id_game, a_id_genre, MAX(latest_report) AS latest_report, AVG(graphics_stars), AVG(speed_stars), AVG(gameplay_stars),
		(AVG(graphics_stars) + AVG(speed_stars) + AVG(gameplay_stars)) / 3 AS overall_stars,
		v_id_compat_rating AS id_compat_rating
	FROM unique_compatibility
	WHERE id_game = a_id_game
		ON DUPLICATE KEY UPDATE
			id_compat_rating = VALUES(id_compat_rating),
			id_genre = IF(a_id_genre = 0, id_genre, VALUES(id_genre)),
			latest_report = VALUES(latest_report),
			overall_stars = VALUES(overall_stars),
			graphics_stars = VALUES(graphics_stars),
			speed_stars = VALUES(speed_stars),
			gameplay_stars = VALUES(gameplay_stars);

	DROP TEMPORARY TABLE IF EXISTS unique_compatibility;
END//

DROP PROCEDURE create_game//
CREATE PROCEDURE create_game (
	a_id_game char(18) CHARACTER SET latin1,
	a_title varchar(255)
)
BEGIN
	DECLARE v_exists tinyint(1);
	SET v_exists = fetch_game_exists_(a_id_game);
	IF v_exists = 0 THEN
		INSERT IGNORE INTO games
			(id_game, title)
		VALUES (a_id_game, a_title);
	ELSE
		-- Some proxy has resulted in a lot of ?s for Unicode chars.
		-- Let's try to fix if possible.
		UPDATE games
		SET title = a_title
		WHERE id_game = a_id_game
			AND title LIKE '%?%'
			AND a_title NOT LIKE '%?%'
			AND verified_title = 0;
	END IF;

	SELECT a_id_game;
END//
delimiter ;


ALTER TABLE report_compatibility
ADD COLUMN disc_crc varchar(8) CHARACTER SET latin1 NOT NULL DEFAULT '';

delimiter //
DROP PROCEDURE report_compat_hit//
CREATE PROCEDURE report_compat_hit (
	OUT a_id_compat int(10) unsigned,
	a_id_compat_rating tinyint(3) unsigned,
	a_id_game char(18) CHARACTER SET latin1,
	a_id_version int(10) unsigned,
	a_id_gpu mediumint(8) unsigned,
	a_id_cpu mediumint(8) unsigned,
	a_id_platform mediumint(8) unsigned,
	a_id_config int(10) unsigned,
	a_id_genre tinyint(3) unsigned,
	a_graphics_stars tinyint(3) unsigned,
	a_speed_stars tinyint(3) unsigned,
	a_gameplay_stars tinyint(3) unsigned,
	a_disc_crc varchar(8) CHARACTER SET latin1
)
BEGIN
	INSERT INTO report_compatibility
		(id_compat_rating, id_game, id_version, id_platform, id_gpu, id_cpu, id_config,
		latest_report, graphics_stars, speed_stars, gameplay_stars, disc_crc)
	VALUES (a_id_compat_rating, a_id_game, a_id_version, a_id_platform, a_id_gpu, a_id_cpu, a_id_config,
		NOW(), a_graphics_stars, a_speed_stars, a_gameplay_stars, a_disc_crc);

	SELECT LAST_INSERT_ID() INTO a_id_compat;

	IF a_id_genre != 0 THEN
		INSERT INTO game_genres
			(id_game, id_genre)
		VALUES (a_id_game, a_id_genre)
			ON DUPLICATE KEY UPDATE
				hits = hits + 1;
	END IF;

	-- Now we need to update the compatibility average.
	CALL update_compat(a_id_game, a_id_genre);
END//
delimiter ;


delimiter //
DROP PROCEDURE IF EXISTS update_compat//
CREATE PROCEDURE update_compat (
	a_id_game char(18) CHARACTER SET latin1,
	a_id_genre tinyint(3) unsigned
)
BEGIN
	DECLARE v_id_compat_rating tinyint(3) unsigned;

	DROP TEMPORARY TABLE IF EXISTS unique_compatibility;
	CREATE TEMPORARY TABLE unique_compatibility
	SELECT
		id_game, MAX(latest_report) AS latest_report, MIN(id_compat_rating) AS id_compat_rating,
		MAX(graphics_stars) AS graphics_stars, MAX(speed_stars) AS speed_stars, MAX(gameplay_stars) AS gameplay_stars
	FROM report_compatibility
	WHERE id_game = a_id_game
	GROUP BY id_game, id_version, id_platform, id_gpu, id_cpu, id_config;

	SET v_id_compat_rating = (
		SELECT id_compat_rating
		FROM unique_compatibility
		WHERE id_game = a_id_game
		GROUP BY id_compat_rating
		ORDER BY COUNT(id_compat_rating) DESC, id_compat_rating ASC
		LIMIT 1
	);

	-- Smarter later, genre later.
	INSERT IGNORE INTO compatibility
		(id_game, id_genre, latest_report, graphics_stars, speed_stars, gameplay_stars, overall_stars, id_compat_rating)
	SELECT
		id_game, a_id_genre, MAX(latest_report) AS latest_report, AVG(graphics_stars), AVG(speed_stars), AVG(gameplay_stars),
		(AVG(graphics_stars) + AVG(speed_stars) + AVG(gameplay_stars)) / 3 AS overall_stars,
		v_id_compat_rating AS id_compat_rating
	FROM unique_compatibility
	WHERE id_game = a_id_game
		ON DUPLICATE KEY UPDATE
			id_compat_rating = VALUES(id_compat_rating),
			id_genre = IF(a_id_genre = 0, id_genre, VALUES(id_genre)),
			latest_report = VALUES(latest_report),
			overall_stars = VALUES(overall_stars),
			graphics_stars = VALUES(graphics_stars),
			speed_stars = VALUES(speed_stars),
			gameplay_stars = VALUES(gameplay_stars);

	DROP TEMPORARY TABLE IF EXISTS unique_compatibility;
END//
delimiter ;


delimiter //
DROP PROCEDURE create_game//
CREATE PROCEDURE create_game (
	a_id_game char(18) CHARACTER SET latin1,
	a_title varchar(255)
)
BEGIN
	DECLARE v_exists tinyint(1);
	SET v_exists = fetch_game_exists_(a_id_game);
	IF v_exists = 0 THEN
		INSERT IGNORE INTO games
			(id_game, title)
		VALUES (a_id_game, a_title);
	ELSE
		SET v_exists = EXISTS (
			SELECT id_game
			FROM games
			WHERE id_game = a_id_game
				AND title LIKE '%?%'
				AND a_title NOT LIKE '%?%'
				AND verified_title = 0
		);

		-- Some proxy has resulted in a lot of ?s for Unicode chars.
		-- Let's try to fix if possible.
		IF v_exists = 1 THEN
			UPDATE games
			SET title = a_title
			WHERE id_game = a_id_game
				AND title LIKE '%?%'
				AND verified_title = 0;
		END IF;
	END IF;

	SELECT a_id_game;
END//
delimiter ;


ALTER TABLE compatibility
CHANGE COLUMN overall_stars overall_stars float(23) NOT NULL DEFAULT 0,
CHANGE COLUMN graphics_stars graphics_stars float(23) NOT NULL DEFAULT 0,
CHANGE COLUMN speed_stars speed_stars float(23) NOT NULL DEFAULT 0,
CHANGE COLUMN gameplay_stars gameplay_stars float(23) unsigned NOT NULL DEFAULT 0;


ALTER TABLE settings
ADD COLUMN current_version_value int(10) unsigned NOT NULL DEFAULT 0;

UPDATE settings
SET current_version_value = min_version_value;

delimiter //
DROP PROCEDURE IF EXISTS update_compat//
CREATE PROCEDURE update_compat (
	a_id_game char(18) CHARACTER SET latin1,
	a_id_genre tinyint(3) unsigned
)
BEGIN
	DECLARE v_id_compat_rating tinyint(3) unsigned;
	DECLARE v_version_value int(10) unsigned;
	DECLARE v_total_compat int(10) unsigned;

	SET v_version_value = (
		SELECT current_version_value
		FROM settings
	);

	IF NOT EXISTS (
		SELECT id_compat
		FROM report_compatibility
			INNER JOIN versions AS v USING (id_version)
		WHERE id_game = a_id_game
			AND v.value >= v_version_value
	)
	THEN
		SET v_version_value = 0;
	END IF;

	DROP TEMPORARY TABLE IF EXISTS unique_compatibility;
	CREATE TEMPORARY TABLE unique_compatibility
	SELECT
		id_game, MAX(latest_report) AS latest_report, MIN(id_compat_rating) AS id_compat_rating,
		MAX(graphics_stars) AS graphics_stars, MAX(speed_stars) AS speed_stars, MAX(gameplay_stars) AS gameplay_stars
	FROM report_compatibility
		INNER JOIN versions AS v USING (id_version)
	WHERE id_game = a_id_game
		AND v.value >= v_version_value
	GROUP BY id_game, id_version, id_platform, id_gpu, id_cpu, id_config;

	SET v_total_compat = (
		SELECT COUNT(id_compat_rating)
		FROM unique_compatibility
	);

	SET v_id_compat_rating = (
		SELECT id_compat_rating
		FROM unique_compatibility
		GROUP BY id_compat_rating
		-- Use the best rating that isn't vastly unpopular.
		ORDER BY IF(COUNT(id_compat_rating) * 100 / v_total_compat >= 5, 1, 0) DESC, id_compat_rating ASC
		LIMIT 1
	);

	-- Smarter later, genre later.
	INSERT IGNORE INTO compatibility
		(id_game, id_genre, latest_report, graphics_stars, speed_stars, gameplay_stars, overall_stars, id_compat_rating)
	SELECT
		id_game, a_id_genre, MAX(latest_report) AS latest_report, AVG(graphics_stars), AVG(speed_stars), AVG(gameplay_stars),
		(AVG(graphics_stars) + AVG(speed_stars) + AVG(gameplay_stars)) / 3 AS overall_stars,
		v_id_compat_rating AS id_compat_rating
	FROM unique_compatibility
		ON DUPLICATE KEY UPDATE
			id_compat_rating = VALUES(id_compat_rating),
			id_genre = IF(a_id_genre = 0, id_genre, VALUES(id_genre)),
			latest_report = VALUES(latest_report),
			overall_stars = VALUES(overall_stars),
			graphics_stars = VALUES(graphics_stars),
			speed_stars = VALUES(speed_stars),
			gameplay_stars = VALUES(gameplay_stars);

	DROP TEMPORARY TABLE IF EXISTS unique_compatibility;
END//
delimiter ;


ALTER TABLE games
CHANGE COLUMN title title varchar(255) CHARACTER SET utf8mb4 NOT NULL DEFAULT '';

delimiter //
DROP PROCEDURE create_game//
CREATE PROCEDURE create_game (
	a_id_game char(18) CHARACTER SET latin1,
	a_title varchar(255) CHARACTER SET utf8mb4
)
BEGIN
	DECLARE v_exists tinyint(1);
	SET v_exists = fetch_game_exists_(a_id_game);
	IF v_exists = 0 THEN
		INSERT IGNORE INTO games
			(id_game, title)
		VALUES (a_id_game, a_title);
	ELSE
		SET v_exists = EXISTS (
			SELECT id_game
			FROM games
			WHERE id_game = a_id_game
				AND (title LIKE '%?%' OR title = '')
				AND a_title NOT LIKE '%?%'
				AND verified_title = 0
		);

		-- Some proxy has resulted in a lot of ?s for Unicode chars.
		-- Let's try to fix if possible.
		IF v_exists = 1 THEN
			UPDATE games
			SET title = a_title
			WHERE id_game = a_id_game
				AND (title LIKE '%?%' OR title = '')
				AND verified_title = 0;
		END IF;
	END IF;

	SELECT a_id_game;
END//
delimiter ;

delimiter //
DROP PROCEDURE IF EXISTS update_compat//
CREATE PROCEDURE update_compat (
	a_id_game char(18) CHARACTER SET latin1,
	a_id_genre tinyint(3) unsigned
)
BEGIN
	DECLARE v_id_compat_rating tinyint(3) unsigned;
	DECLARE v_version_value int(10) unsigned;
	DECLARE v_total_compat int(10) unsigned;

	SET v_version_value = (
		SELECT current_version_value
		FROM settings
	);

	IF NOT EXISTS (
		SELECT id_compat
		FROM report_compatibility
			INNER JOIN versions AS v USING (id_version)
		WHERE id_game = a_id_game
			AND v.value >= v_version_value
	)
	THEN
		SET v_version_value = 0;
	END IF;

	DROP TEMPORARY TABLE IF EXISTS unique_compatibility;
	CREATE TEMPORARY TABLE unique_compatibility
	SELECT
		id_game, MAX(latest_report) AS latest_report, MIN(id_compat_rating) AS id_compat_rating,
		MAX(graphics_stars) AS graphics_stars, MAX(speed_stars) AS speed_stars, MAX(gameplay_stars) AS gameplay_stars
	FROM report_compatibility
		INNER JOIN versions AS v USING (id_version)
	WHERE id_game = a_id_game
		AND v.value >= v_version_value
	GROUP BY id_game, id_version, id_platform, id_gpu, id_cpu, id_config;

	SET v_total_compat = (
		SELECT COUNT(id_compat_rating)
		FROM unique_compatibility
	);

	SET v_id_compat_rating = (
		SELECT id_compat_rating
		FROM unique_compatibility
		GROUP BY id_compat_rating
		-- Use the best rating that isn't vastly unpopular.
		ORDER BY IF(COUNT(id_compat_rating) * 100 / v_total_compat >= 5, 1, 0) DESC, id_compat_rating ASC
		LIMIT 1
	);

	-- Smarter later, genre later.
	INSERT IGNORE INTO compatibility
		(id_game, id_genre, latest_report, graphics_stars, speed_stars, gameplay_stars, overall_stars, id_compat_rating)
	SELECT
		a_id_game, a_id_genre, MAX(latest_report) AS latest_report, AVG(graphics_stars), AVG(speed_stars), AVG(gameplay_stars),
		(AVG(graphics_stars) + AVG(speed_stars) + AVG(gameplay_stars)) / 3 AS overall_stars,
		v_id_compat_rating AS id_compat_rating
	FROM unique_compatibility
		ON DUPLICATE KEY UPDATE
			id_compat_rating = VALUES(id_compat_rating),
			id_genre = IF(a_id_genre = 0, id_genre, VALUES(id_genre)),
			latest_report = VALUES(latest_report),
			overall_stars = VALUES(overall_stars),
			graphics_stars = VALUES(graphics_stars),
			speed_stars = VALUES(speed_stars),
			gameplay_stars = VALUES(gameplay_stars);

	DROP TEMPORARY TABLE IF EXISTS unique_compatibility;
END//
delimiter ;

ALTER TABLE compatibility
CHANGE COLUMN id_game `id_game` char(18) CHARACTER SET latin1 NOT NULL COMMENT 'Without hyphen.';

ALTER TABLE report_compatibility
CHANGE COLUMN id_game `id_game` char(18) CHARACTER SET latin1 NOT NULL COMMENT 'Without hyphen.';

ALTER TABLE game_genres
CHANGE COLUMN id_game `id_game` char(18) CHARACTER SET latin1 NOT NULL COMMENT 'Without hyphen.';

CREATE TABLE game_families (
	`id_game_primary` char(18) CHARACTER SET latin1 NOT NULL COMMENT 'Without hyphen.',
	`id_game` char(18) CHARACTER SET latin1 NOT NULL COMMENT 'Without hyphen.',
	PRIMARY KEY (id_game_primary, id_game),
	KEY id_game (id_game)
) ENGINE=MyISAM;


delimiter //
DROP PROCEDURE create_game_family_name//
CREATE PROCEDURE create_game_family_name (
	a_title varchar(255) CHARACTER SET utf8mb4
)
BEGIN
	DECLARE v_id_game_primary char(18) CHARACTER SET latin1;
	SET v_id_game_primary = (
		SELECT SUBSTRING(id_game, 1, 9)
		FROM games
		WHERE title = a_title
		ORDER BY
			CASE SUBSTRING(id_game, 3, 1) WHEN 'U' THEN 1 WHEN 'J' THEN 2 WHEN 'E' THEN 3 ELSE 4 END,
			IF(SUBSTRING(id_game, 1, 1) = 'U', 1, 2)
		LIMIT 1
	);

	DELETE FROM game_families
	WHERE id_game_primary != v_id_game_primary
		AND id_game IN (
			SELECT id_game
			FROM games
			WHERE title = a_title
		);

	INSERT IGNORE INTO game_families
		(id_game_primary, id_game)
	SELECT v_id_game_primary, id_game
	FROM games
	WHERE title = a_title;

	SELECT id_game_primary, COUNT(id_game)
	FROM game_families
	WHERE id_game_primary = v_id_game_primary
	GROUP BY id_game_primary;
END//
delimiter ;

delimiter //
DROP PROCEDURE create_game_family_name_like//
CREATE PROCEDURE create_game_family_name_like (
	a_title varchar(255) CHARACTER SET utf8mb4
)
BEGIN
	DECLARE v_id_game_primary char(18) CHARACTER SET latin1;
	SET v_id_game_primary = (
		SELECT SUBSTRING(id_game, 1, 9)
		FROM games
		WHERE title LIKE a_title
		ORDER BY
			CASE SUBSTRING(id_game, 3, 1) WHEN 'U' THEN 1 WHEN 'J' THEN 2 WHEN 'E' THEN 3 ELSE 4 END,
			IF(SUBSTRING(id_game, 1, 1) = 'U', 1, 2)
		LIMIT 1
	);

	DELETE FROM game_families
	WHERE id_game_primary != v_id_game_primary
		AND id_game IN (
			SELECT id_game
			FROM games
			WHERE title LIKE a_title
		);

	INSERT IGNORE INTO game_families
		(id_game_primary, id_game)
	SELECT v_id_game_primary, id_game
	FROM games
	WHERE title LIKE a_title;

	SELECT id_game_primary, COUNT(id_game)
	FROM game_families
	WHERE id_game_primary = v_id_game_primary
	GROUP BY id_game_primary;
END//
delimiter ;

delimiter //
DROP PROCEDURE add_game_family_name_like//
CREATE PROCEDURE add_game_family_name_like (
	a_title_primary varchar(255) CHARACTER SET utf8mb4,
	a_title varchar(255) CHARACTER SET utf8mb4
)
BEGIN
	DECLARE v_id_game_primary char(18) CHARACTER SET latin1;
	SET v_id_game_primary = (
		SELECT SUBSTRING(id_game, 1, 9)
		FROM games
		WHERE title LIKE a_title_primary
		ORDER BY
			CASE SUBSTRING(id_game, 3, 1) WHEN 'U' THEN 1 WHEN 'J' THEN 2 WHEN 'E' THEN 3 ELSE 4 END,
			IF(SUBSTRING(id_game, 1, 1) = 'U', 1, 2)
		LIMIT 1
	);

	DELETE FROM game_families
	WHERE id_game_primary != v_id_game_primary
		AND id_game IN (
			SELECT id_game
			FROM games
			WHERE title LIKE a_title
		);

	INSERT IGNORE INTO game_families
		(id_game_primary, id_game)
	SELECT v_id_game_primary, id_game
	FROM games
	WHERE title LIKE a_title;

	SELECT id_game_primary, COUNT(id_game)
	FROM game_families
	WHERE id_game_primary = v_id_game_primary
	GROUP BY id_game_primary;
END//
delimiter ;

delimiter //
DROP PROCEDURE add_game_family_game_like//
CREATE PROCEDURE add_game_family_game_like (
	a_id_game_primary char(18) CHARACTER SET latin1,
	a_title varchar(255) CHARACTER SET utf8mb4
)
BEGIN
	DELETE FROM game_families
	WHERE id_game_primary != a_id_game_primary
		AND id_game IN (
			SELECT id_game
			FROM games
			WHERE title LIKE a_title
		);

	INSERT IGNORE INTO game_families
		(id_game_primary, id_game)
	SELECT a_id_game_primary, id_game
	FROM games
	WHERE title LIKE a_title;

	SELECT id_game_primary, COUNT(id_game)
	FROM game_families
	WHERE id_game_primary = a_id_game_primary
	GROUP BY id_game_primary;
END//
delimiter ;

delimiter //
DROP PROCEDURE add_game_genre//
CREATE PROCEDURE add_game_genre (
	a_title varchar(255) CHARACTER SET utf8mb4,
	a_genre_title varchar(255)
)
BEGIN
	DROP TEMPORARY TABLE IF EXISTS tmp_genre_games;
	CREATE TEMPORARY TABLE tmp_genre_games (
		PRIMARY KEY (id_game)
	)
	SELECT id_game
	FROM games
	WHERE title LIKE a_title
	UNION
	SELECT id_game
	FROM game_families
	WHERE id_game_primary IN (
		SELECT id_game_primary
		FROM game_families
		WHERE id_game IN (
				SELECT id_game
				FROM games
				WHERE title LIKE a_title
			)
		);

	INSERT IGNORE INTO game_genres
		(id_game, id_genre, hits)
	SELECT g.id_game, ge.id_genre, 1
	FROM tmp_genre_games AS g
		INNER JOIN genres AS ge
	WHERE ge.title LIKE a_genre_title;

	SELECT id_game, GROUP_CONCAT(title)
	FROM game_genres
		NATURAL JOIN genres
	WHERE id_game IN (
			SELECT id_game
			FROM tmp_genre_games
		)
	GROUP BY id_game;
END//
delimiter ;

delimiter //
DROP PROCEDURE create_game//
CREATE PROCEDURE create_game (
	a_id_game char(18) CHARACTER SET latin1,
	a_title varchar(255) CHARACTER SET utf8mb4
)
BEGIN
	DECLARE v_exists tinyint(1);
	SET v_exists = fetch_game_exists_(a_id_game);
	IF v_exists = 0 THEN
		INSERT IGNORE INTO games
			(id_game, title)
		VALUES (a_id_game, IF(a_title = '', '(untitled homebrew)', a_title));
	ELSE
		SET v_exists = EXISTS (
			SELECT id_game
			FROM games
			WHERE id_game = a_id_game
				AND (title LIKE '%?%' OR title = '' OR title = '(untitled homebrew)')
				AND a_title NOT LIKE '%?%' AND a_title != ''
				AND verified_title = 0
		);

		-- Some proxy has resulted in a lot of ?s for Unicode chars.
		-- Let's try to fix if possible.
		IF v_exists = 1 THEN
			UPDATE games
			SET title = a_title
			WHERE id_game = a_id_game
				AND (title LIKE '%?%' OR title = '' OR title = '(untitled homebrew)')
				AND verified_title = 0;
		END IF;
	END IF;

	SELECT a_id_game;
END//
delimiter ;

-- Workaround previous bug is storing extension data.

delimiter //
DROP PROCEDURE IF EXISTS create_gpu//
CREATE PROCEDURE create_gpu (
	a_short_desc varchar(96),
	a_long_desc varchar(16384),
	a_nickname varchar(128)
)
BEGIN
	DECLARE existed tinyint(1) unsigned DEFAULT 0;
	DECLARE v_id_gpu mediumint(8) unsigned;
	DECLARE v_hash binary(20) DEFAULT UNHEX(SHA1(CONCAT(a_short_desc, a_long_desc)));

	SET v_id_gpu = fetch_gpu_(a_short_desc, a_long_desc, v_hash);
	IF v_id_gpu IS NULL THEN
		INSERT IGNORE INTO gpus
			(short_desc, long_desc, nickname, hash)
		VALUES (a_short_desc, a_long_desc, a_nickname, v_hash);

		-- Re-select in case someone else inserted.
		SET v_id_gpu = fetch_gpu_(a_short_desc, a_long_desc, v_hash);
	ELSE
		SET existed = EXISTS (
			SELECT id_gpu
			FROM gpu_extension_map
			WHERE id_gpu = v_id_gpu
		);
	END IF;

	SELECT v_id_gpu, existed;
END//

DROP PROCEDURE IF EXISTS create_gpu_extension//
CREATE PROCEDURE create_gpu_extension (
	a_id_gpu mediumint(8) unsigned,
	a_name varchar(128)
)
BEGIN
	DECLARE v_id_gpu_ext mediumint(8) unsigned;

	SET v_id_gpu_ext = fetch_gpu_ext_(a_name);
	IF v_id_gpu_ext IS NULL THEN
		INSERT IGNORE INTO gpu_extensions
			(name)
		VALUES (a_name);

		-- Re-select in case someone else inserted.
		SET v_id_gpu_ext = fetch_gpu_ext_(a_name);
	END IF;

	INSERT IGNORE INTO gpu_extension_map
		(id_gpu, id_gpu_ext)
	VALUES (a_id_gpu, v_id_gpu_ext);

	SELECT v_id_gpu_ext;
END//
delimiter ;


delimiter //
DROP PROCEDURE IF EXISTS create_game//
CREATE PROCEDURE create_game (
	a_id_game char(18) CHARACTER SET latin1,
	a_title varchar(255) CHARACTER SET utf8mb4
)
BEGIN
	DECLARE v_exists tinyint(1);
	DECLARE v_homebrew tinyint(1);
	DECLARE v_result varchar(18) CHARACTER SET latin1;

	SET v_exists = fetch_game_exists_(a_id_game);
	SET v_homebrew = IF(a_id_game LIKE '%\_', 1, 0);
	SET v_result = a_id_game;

	IF v_exists = 0 AND v_homebrew = 0 THEN
		INSERT IGNORE INTO games
			(id_game, title)
		VALUES (a_id_game, IF(a_title = '', '(untitled homebrew)', a_title));
	ELSEIF v_exists = 0 THEN
		SET v_result = '';
	ELSE
		SET v_exists = EXISTS (
			SELECT id_game
			FROM games
			WHERE id_game = a_id_game
				AND (title LIKE '%?%' OR title = '' OR title = '(untitled homebrew)')
				AND a_title NOT LIKE '%?%' AND a_title != ''
				AND verified_title = 0
		);

		-- Some proxy has resulted in a lot of ?s for Unicode chars.
		-- Let's try to fix if possible.
		IF v_exists = 1 THEN
			UPDATE games
			SET title = a_title
			WHERE id_game = a_id_game
				AND (title LIKE '%?%' OR title = '' OR title = '(untitled homebrew)')
				AND verified_title = 0;
		END IF;
	END IF;

	SELECT v_result;
END//

DROP PROCEDURE IF EXISTS report_message_hit//
CREATE PROCEDURE report_message_hit (
	a_id_msg int(10) unsigned,
	a_id_version int(10) unsigned,
	a_id_gpu mediumint(8) unsigned,
	a_id_cpu mediumint(8) unsigned,
	a_id_platform mediumint(8) unsigned,
	a_id_config int(10) unsigned
)
BEGIN
	INSERT INTO report_message_versions
		(id_msg, id_version, first_report, latest_report)
	VALUES (a_id_msg, a_id_version, NOW(), NOW())
		ON DUPLICATE KEY UPDATE
			latest_report = NOW(),
			hits = LEAST(65535, hits + 1);

	INSERT INTO report_message_gpus
		(id_msg, id_gpu, first_report, latest_report)
	VALUES (a_id_msg, a_id_gpu, NOW(), NOW())
		ON DUPLICATE KEY UPDATE
			latest_report = NOW(),
			hits = LEAST(65535, hits + 1);

	INSERT INTO report_message_cpus
		(id_msg, id_cpu, first_report, latest_report)
	VALUES (a_id_msg, a_id_cpu, NOW(), NOW())
		ON DUPLICATE KEY UPDATE
			latest_report = NOW(),
			hits = LEAST(65535, hits + 1);

	INSERT INTO report_message_platforms
		(id_msg, id_platform, first_report, latest_report)
	VALUES (a_id_msg, a_id_platform, NOW(), NOW())
		ON DUPLICATE KEY UPDATE
			latest_report = NOW(),
			hits = LEAST(65535, hits + 1);

	INSERT INTO report_message_configs
		(id_msg, id_config, first_report, latest_report)
	VALUES (a_id_msg, a_id_config, NOW(), NOW())
		ON DUPLICATE KEY UPDATE
			latest_report = NOW(),
			hits = LEAST(65535, hits + 1);
END//
delimiter ;

CREATE TABLE config_data (
	id_config_data mediumint(8) unsigned NOT NULL auto_increment,
	value varchar(255) CHARACTER SET latin1 NOT NULL,
	PRIMARY KEY (id_config_data),
	UNIQUE KEY value (value)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

delimiter //
CREATE FUNCTION fetch_config_data_ (
	a_value varchar(255) CHARACTER SET latin1
) RETURNS mediumint(8) unsigned READS SQL DATA
BEGIN
	RETURN (
		SELECT id_config_data
		FROM config_data
		WHERE value = a_value
		LIMIT 1
	);
END//

DROP PROCEDURE IF EXISTS set_config_value//
CREATE PROCEDURE set_config_value (
	a_id_config int(10) unsigned,
	a_key varchar(64) CHARACTER SET latin1,
	a_value varchar(255) CHARACTER SET latin1
)
BEGIN
	DECLARE v_id_config_setting mediumint(8) unsigned;
	DECLARE v_id_config_data mediumint(8) unsigned;

	SET v_id_config_setting = fetch_config_setting_(a_key);
	IF v_id_config_setting IS NULL THEN
		INSERT IGNORE INTO config_settings
			(title)
		VALUES (a_key);

		-- Re-select in case someone else inserted.
		SET v_id_config_setting = fetch_config_setting_(a_key);
	END IF;

	SET v_id_config_data = fetch_config_data_(a_value);
	IF v_id_config_data IS NULL THEN
		INSERT IGNORE INTO config_data
			(value)
		VALUES (a_value);

		-- Re-select in case someone else inserted.
		SET v_id_config_data = fetch_config_data_(a_value);
	END IF;

	INSERT IGNORE INTO config_values
		(id_config, id_config_setting, id_config_data)
	VALUES (a_id_config, v_id_config_setting, v_id_config_data);

	SELECT v_id_config_setting;
END//
delimiter ;

ALTER TABLE config_values
ADD COLUMN id_config_data mediumint(8) unsigned NOT NULL;

INSERT INTO config_data
	(value)
SELECT DISTINCT value
FROM config_values;

UPDATE config_values AS cv
	INNER JOIN config_data AS cd USING (value)
SET cv.id_config_data = cd.id_config_data;

ALTER TABLE config_values
DROP COLUMN value;

ALTER TABLE games
ADD COLUMN module_name varchar(32) NOT NULL DEFAULT '',
ADD COLUMN module_crc int(10) unsigned NOT NULL DEFAULT 0;

delimiter //
DROP PROCEDURE IF EXISTS create_game_crc//
CREATE PROCEDURE create_game_crc (
	a_id_game char(18) CHARACTER SET latin1,
	a_title varchar(255) CHARACTER SET utf8mb4,
	a_module_name varchar(32),
	a_module_crc int(10) unsigned
)
BEGIN
	DECLARE v_exists tinyint(1);
	DECLARE v_update_module tinyint(1);
	DECLARE v_homebrew tinyint(1);
	DECLARE v_result varchar(18) CHARACTER SET latin1;

	SET v_exists = fetch_game_exists_(a_id_game);
	SET v_homebrew = IF(a_id_game LIKE '%\_', 1, 0);
	SET v_result = a_id_game;

	IF v_exists = 0 AND v_homebrew = 0 THEN
		INSERT IGNORE INTO games
			(id_game, title, module_name, module_crc)
		VALUES (a_id_game, IF(a_title = '', '(untitled homebrew)', a_title), a_module_name, a_module_crc);
	ELSEIF v_exists = 0 THEN
		SET v_result = '';
	ELSE
		SET v_update_module = EXISTS (
			SELECT id_game
			FROM games
			WHERE id_game = a_id_game
				AND module_name = ''
				AND module_crc = 0
		);

		IF v_update_module = 1 AND a_module_crc != 0 THEN
			UPDATE games
			SET module_name = a_module_name,
				module_crc = a_module_crc
			WHERE id_game = a_id_game;
		END IF;

		SET v_exists = EXISTS (
			SELECT id_game
			FROM games
			WHERE id_game = a_id_game
				AND (title LIKE '%?%' OR title = '' OR title = '(untitled homebrew)')
				AND a_title NOT LIKE '%?%' AND a_title != ''
				AND verified_title = 0
		);

		-- Some proxy has resulted in a lot of ?s for Unicode chars.
		-- Let's try to fix if possible.
		IF v_exists = 1 THEN
			UPDATE games
			SET title = a_title
			WHERE id_game = a_id_game
				AND (title LIKE '%?%' OR title = '' OR title = '(untitled homebrew)')
				AND verified_title = 0;
		END IF;
	END IF;

	SELECT v_result;
END//
delimiter ;


-- 2026-11-08: kinds marked as noise; incoming messages of a blocked kind are dropped (lib/kinds.js, tools/kind).
ALTER TABLE report_message_kinds
ADD COLUMN blocked tinyint(1) unsigned NOT NULL DEFAULT 0;


-- 2026-11-08: indexes for the log lists and grouped view; dropped ones nothing read (performance_schema, 10 days).
ALTER TABLE report_messages ADD INDEX `id_msg_kind-status-hash` (id_msg_kind, status, formatted_hash, id_game);
ALTER TABLE report_message_platforms ADD INDEX `id_platform-id_msg` (id_platform, id_msg);
ALTER TABLE report_message_cpus ADD INDEX `id_cpu-id_msg` (id_cpu, id_msg);
ALTER TABLE report_message_gpus ADD INDEX `id_gpu-id_msg` (id_gpu, id_msg);
ALTER TABLE report_messages DROP INDEX `id_msg_kind`, DROP INDEX `status`;
ALTER TABLE report_message_configs DROP INDEX `id_config-latest_report`;
ALTER TABLE report_compatibility DROP INDEX `id_config`;
ALTER TABLE versions DROP INDEX `value`, DROP INDEX `title-id_version`;


-- 2026-11-08: resolve/ignore with fixed-in version title, note and time; create_report_message2 reopens at the fixed build
-- itself, and reopens 'ignored' messages only when they were ignored as of a version.  Instant (metadata-only) changes.
ALTER TABLE report_messages
	MODIFY COLUMN status enum('new', 'resolved', 'reoccurring', 'ignored') NOT NULL DEFAULT 'new',
	ADD COLUMN resolved_version varchar(32) CHARACTER SET latin1 NOT NULL DEFAULT '' COMMENT 'Fixed-in version as given (resolved_version_value is its numeric value).',
	ADD COLUMN resolve_note varchar(1024) NOT NULL DEFAULT '',
	ADD COLUMN resolved_at datetime NULL DEFAULT NULL,
	ALGORITHM=INSTANT;

DROP PROCEDURE IF EXISTS create_report_message2;
delimiter //
CREATE DEFINER=CURRENT_USER PROCEDURE create_report_message2 (
	a_id_msg_kind int(10) unsigned,
	a_id_game char(18) CHARACTER SET latin1,
	a_formatted_message varchar(4096),
	a_id_version int(10) unsigned
)
BEGIN
	DECLARE v_id_msg int(10) unsigned;
	DECLARE v_status enum('new', 'resolved', 'reoccurring', 'ignored');
	DECLARE v_formatted_hash binary(20) DEFAULT UNHEX(SHA1(a_formatted_message));
	DECLARE v_version_value int(10) unsigned;
	DECLARE v_resolved_value int(10) unsigned;

	SELECT id_msg, status, resolved_version_value
	INTO v_id_msg, v_status, v_resolved_value
	FROM report_messages
	WHERE id_msg_kind = a_id_msg_kind
		AND id_game = a_id_game
		AND formatted_hash = v_formatted_hash
		AND formatted_message = a_formatted_message
	LIMIT 1;

	-- Resolved: reopen when reported from the fixed-in version or newer.  Ignored: only if it was ignored as of a version.
	IF v_status = 'resolved' OR (v_status = 'ignored' AND v_resolved_value > 0) THEN
		SET v_version_value = (
			SELECT value
			FROM versions
			WHERE id_version = a_id_version
			LIMIT 1
		);

		IF v_version_value >= v_resolved_value THEN
			UPDATE report_messages
			SET status = 'reoccurring'
			WHERE id_msg = v_id_msg
				AND status = v_status
				AND resolved_version_value <= v_version_value
			LIMIT 1;
		END IF;
	ELSEIF v_id_msg IS NULL THEN
		INSERT IGNORE INTO report_messages
			(id_msg_kind, id_game, formatted_hash, formatted_message)
		VALUES (a_id_msg_kind, a_id_game, v_formatted_hash, a_formatted_message);

		SET v_id_msg = (
			SELECT id_msg
			FROM report_messages
			WHERE id_msg_kind = a_id_msg_kind
				AND id_game = a_id_game
				AND formatted_hash = v_formatted_hash
				AND formatted_message = a_formatted_message
			LIMIT 1
		);
	END IF;

	SELECT v_id_msg;
END//
delimiter ;


-- 2026-11-12: individual message reports, the newest 100 per message (lib/logs/reports.js; /logs/message/:id, /logs/all), and
-- ingest counters per hour and outcome (lib/stats.js; /stats).  New tables only.
CREATE TABLE IF NOT EXISTS report_message_reports (
	id_report int(10) unsigned NOT NULL AUTO_INCREMENT,
	id_msg int(10) unsigned NOT NULL,
	reported_at datetime NOT NULL,
	id_version int(10) unsigned NOT NULL,
	id_platform mediumint(8) unsigned NOT NULL,
	id_gpu mediumint(8) unsigned NOT NULL,
	id_cpu mediumint(8) unsigned NOT NULL,
	id_config int(10) unsigned NOT NULL,
	ticks bigint(20) unsigned NULL DEFAULT NULL COMMENT 'Emulated CPU cycles since boot',
	seconds_played double NULL DEFAULT NULL COMMENT 'Emulated seconds since boot',
	fps float NULL DEFAULT NULL,
	vps float NULL DEFAULT NULL,
	savestate_used tinyint(1) unsigned NULL DEFAULT NULL,
	pixel_width smallint(5) unsigned NULL DEFAULT NULL,
	pixel_height smallint(5) unsigned NULL DEFAULT NULL,
	sdkver int(10) unsigned NULL DEFAULT NULL,
	module_ver int(11) NULL DEFAULT NULL,
	firmware varchar(16) NOT NULL DEFAULT '',
	file_type varchar(24) NOT NULL DEFAULT '',
	disc_container varchar(8) NOT NULL DEFAULT '',
	os varchar(24) NOT NULL DEFAULT '',
	os_build varchar(24) NOT NULL DEFAULT '',
	device_model varchar(48) NOT NULL DEFAULT '',
	PRIMARY KEY (id_report),
	KEY `id_msg-id_report` (id_msg, id_report)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS report_stats (
	hour datetime NOT NULL COMMENT 'UTC, start of the hour',
	type varchar(16) CHARACTER SET ascii NOT NULL COMMENT 'message or compat',
	outcome varchar(32) CHARACTER SET ascii NOT NULL,
	count int(10) unsigned NOT NULL DEFAULT 0,
	PRIMARY KEY (hour, type, outcome)
) ENGINE=InnoDB DEFAULT CHARSET=ascii;

-- 2026-11-12: incoming reports per day and PPSSPP version, counted before anything is dropped (lib/stats.js; /stats).
CREATE TABLE IF NOT EXISTS report_version_stats (
	day date NOT NULL COMMENT 'UTC',
	type varchar(16) CHARACTER SET ascii NOT NULL COMMENT 'message or compat',
	version varchar(32) CHARACTER SET ascii NOT NULL COMMENT 'As sent, cut to 32 characters; (none) if missing',
	count int(10) unsigned NOT NULL DEFAULT 0,
	PRIMARY KEY (day, type, version)
) ENGINE=InnoDB DEFAULT CHARSET=ascii;

-- 2026-11-30: game block rules (lib/blockrules.js, tools/block, /api/v1/block-rules): reports from matching games are dropped.
CREATE TABLE IF NOT EXISTS report_block_rules (
	id_rule int(10) unsigned NOT NULL AUTO_INCREMENT,
	match_type enum('game', 'game_prefix', 'title', 'module') CHARACTER SET ascii NOT NULL,
	pattern varchar(255) NOT NULL,
	scope enum('all', 'messages', 'crashes') CHARACTER SET ascii NOT NULL DEFAULT 'all',
	note varchar(255) NOT NULL DEFAULT '',
	created_at datetime NOT NULL,
	hits int(10) unsigned NOT NULL DEFAULT 0,
	last_hit datetime NULL DEFAULT NULL,
	PRIMARY KEY (id_rule)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 2026-11-30: per report, the boot module (name + CRC32 of the ELF), the disc image check against PPSSPP's game DB, and whether a
-- crash was reported with the button.  Sent by newer builds; NULL/'' from older ones (module_name/module_crc were always sent).
ALTER TABLE report_message_reports
	ADD COLUMN module_name varchar(32) NOT NULL DEFAULT '',
	ADD COLUMN module_crc int(10) unsigned NULL DEFAULT NULL,
	ADD COLUMN disc_size bigint(20) unsigned NULL DEFAULT NULL,
	ADD COLUMN disc_db varchar(16) NULL DEFAULT NULL COMMENT 'match | size_mismatch | unknown_id | empty = no disc image',
	ADD COLUMN crash_manual tinyint(1) unsigned NULL DEFAULT NULL,
	ALGORITHM=INSTANT;

-- 2026-11-30: block rules can leave games with a real PSP serial alone (the original PES games that eFootball mods are made from).
ALTER TABLE report_block_rules
	ADD COLUMN keep_real_ids tinyint(1) unsigned NOT NULL DEFAULT 0 AFTER scope, ALGORITHM=INSTANT;

-- 2026-12-01: crash groups (lib/crashes.js): crash messages of a game grouped by crash type + location (module.section+offset of
-- the top stack frame, or the PC).  report_crash_messages maps each crash message to its group.  Fill with tools/crashes backfill.
CREATE TABLE IF NOT EXISTS report_crash_groups (
	id_crash int(10) unsigned NOT NULL AUTO_INCREMENT,
	id_game char(18) CHARACTER SET latin1 NOT NULL,
	crash_type varchar(48) NOT NULL,
	location varchar(128) NOT NULL,
	status enum('new', 'resolved', 'reoccurring', 'ignored') CHARACTER SET ascii NOT NULL DEFAULT 'new',
	resolved_version varchar(32) NOT NULL DEFAULT '',
	resolved_version_value int(10) unsigned NOT NULL DEFAULT 0,
	resolve_note varchar(1024) NOT NULL DEFAULT '',
	resolved_at datetime NULL DEFAULT NULL,
	first_report datetime NOT NULL,
	latest_report datetime NOT NULL,
	hits int(10) unsigned NOT NULL DEFAULT 0,
	hits_modified int(10) unsigned NOT NULL DEFAULT 0 COMMENT 'Reports whose disc image did not match the game DB.',
	latest_version varchar(32) NOT NULL DEFAULT '',
	latest_version_value int(10) unsigned NOT NULL DEFAULT 0,
	id_msg_latest int(10) unsigned NOT NULL,
	PRIMARY KEY (id_crash),
	UNIQUE KEY `game-signature` (id_game, crash_type, location),
	KEY `status-latest_report` (status, latest_report),
	KEY `status-hits` (status, hits)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS report_crash_messages (
	id_msg int(10) unsigned NOT NULL,
	id_crash int(10) unsigned NOT NULL,
	PRIMARY KEY (id_msg),
	KEY `id_crash-id_msg` (id_crash, id_msg)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 2026-12-01: groups are keyed by game + location only (the crash type at one point varies with the bad pointer's value);
-- crash_types lists every type seen.  The location index finds the same crash point in other games.  Emptied and rebuilt with
-- tools/crashes backfill.
TRUNCATE TABLE report_crash_messages;
TRUNCATE TABLE report_crash_groups;
ALTER TABLE report_crash_groups
	ADD COLUMN crash_types varchar(255) NOT NULL DEFAULT '' AFTER crash_type,
	ADD COLUMN user_note varchar(512) NOT NULL DEFAULT '' COMMENT 'For players: shown in PPSSPP for a known crash (later).' AFTER resolved_at,
	ADD COLUMN user_note_at datetime NULL DEFAULT NULL AFTER user_note,
	DROP INDEX `game-signature`,
	ADD UNIQUE KEY `game-location` (id_game, location),
	ADD INDEX location (location);

-- 2026-12-04: GPU models (lib/gpus.js, lib/gpumodels.js, pages /gpus).  The gpus table has one row per GPU string (every driver
-- build); these map each row to a model.  Filled by the server's refresh and `tools/gpus map|rebuild`.
CREATE TABLE IF NOT EXISTS report_gpu_models (
	id_gpu_model mediumint(8) unsigned NOT NULL AUTO_INCREMENT,
	vendor varchar(32) NOT NULL,
	model varchar(128) NOT NULL,
	PRIMARY KEY (id_gpu_model),
	UNIQUE KEY `vendor-model` (vendor, model)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS report_gpu_info (
	id_gpu mediumint(8) unsigned NOT NULL,
	id_gpu_model mediumint(8) unsigned NOT NULL,
	api varchar(8) CHARACTER SET ascii NOT NULL DEFAULT '' COMMENT 'GL, GLES, Vulkan, D3D11, D3D9, Metal or empty',
	driver varchar(128) NOT NULL DEFAULT '' COMMENT 'Driver version without build hashes',
	PRIMARY KEY (id_gpu),
	KEY `id_gpu_model` (id_gpu_model)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 2026-12-14: crash reports from newer builds send "modules", the loaded modules (name, load_address and size of the code) as JSON
-- (lib/modules.js).  Stored per report, cleaned up; NULL when not sent.  The crash pages show the PC and RA as module+offset.
ALTER TABLE report_message_reports
	ADD COLUMN modules text NULL DEFAULT NULL, ALGORITHM=INSTANT;

-- 2026-12-18: message blocks (lib/msgblocks.js, tools/message): one message text of one kind, in one game (id_game) or in every
-- game (id_game NULL).  Incoming reports of it are dropped (outcome blocked_message); blocking marks the covered messages ignored.
CREATE TABLE IF NOT EXISTS report_message_blocks (
	id_block int(10) unsigned NOT NULL AUTO_INCREMENT,
	id_msg_kind int(10) unsigned NOT NULL,
	message_text varchar(4096) CHARACTER SET utf8mb3 NOT NULL,
	text_hash binary(20) NOT NULL,
	id_game char(18) CHARACTER SET latin1 NULL DEFAULT NULL,
	id_msg int(10) unsigned NOT NULL DEFAULT 0 COMMENT 'The message the block was made from.',
	note varchar(255) NOT NULL DEFAULT '',
	created_at datetime NOT NULL,
	hits int(10) unsigned NOT NULL DEFAULT 0,
	last_hit datetime NULL DEFAULT NULL,
	PRIMARY KEY (id_block),
	KEY `id_msg_kind-text_hash` (id_msg_kind, text_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 2026-12-19: ad hoc relay server monitor (lib/adhoc.js, /adhoc): one row per listed server per check (every 15 minutes, kept 30
-- days).  adhoc_ms / relay_ms = TCP connect time to ports 27312 / 27313, NULL = no answer; players = from the server's status file.
CREATE TABLE IF NOT EXISTS report_adhoc_checks (
	id_check int(10) unsigned NOT NULL AUTO_INCREMENT,
	checked_at datetime NOT NULL,
	host varchar(255) NOT NULL,
	ip varchar(45) CHARACTER SET ascii NULL DEFAULT NULL,
	adhoc_ms float NULL DEFAULT NULL,
	relay_ms float NULL DEFAULT NULL,
	players int(10) unsigned NULL DEFAULT NULL,
	error varchar(128) NOT NULL DEFAULT '',
	PRIMARY KEY (id_check),
	KEY `host-checked_at` (host, checked_at),
	KEY checked_at (checked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Games being played on the ad hoc servers (lib/adhoc.js): one row per check, server and game with players, as the server's
-- status file names it (matched to games when read, by lib/gamenames.js).  Kept 30 days.
CREATE TABLE IF NOT EXISTS report_adhoc_game_checks (
	id_game_check int(10) unsigned NOT NULL AUTO_INCREMENT,
	checked_at datetime NOT NULL,
	host varchar(255) NOT NULL,
	name varchar(128) NOT NULL DEFAULT '',
	ids varchar(255) CHARACTER SET ascii NOT NULL DEFAULT '',
	players smallint(5) unsigned NOT NULL,
	rooms smallint(5) unsigned NOT NULL DEFAULT 0,
	PRIMARY KEY (id_game_check),
	KEY checked_at (checked_at),
	KEY `host-checked_at` (host, checked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 2026-12-21: crash reports from PPSSPP 2.0.2+ send "adhoc", the ad hoc networking state at the crash (lib/adhocstate.js), as JSON.
-- Stored per report with only the known keys; NULL when not sent.  Shown on the crash/report pages and in the API.
ALTER TABLE report_message_reports
	ADD COLUMN adhoc varchar(255) NULL DEFAULT NULL, ALGORITHM=INSTANT;

-- 2026-12-27: the game catalogue (lib/gamedb.js, tools/gamedb build): releases = one game across regions, re-releases and UMD/PSN
-- versions; every known product ID ("serial", ULUS10041) belongs to exactly one release.  Ids are stable across rebuilds; ids that
-- disappear (merged into another release) get a redirect.  Replaces game_families.
CREATE TABLE IF NOT EXISTS game_releases (
	id_release int(10) unsigned NOT NULL AUTO_INCREMENT,
	title varchar(255) NOT NULL,
	title_orig varchar(255) NULL DEFAULT NULL COMMENT 'Japanese/Asian title when it differs from the display title',
	kind varchar(16) CHARACTER SET ascii NOT NULL COMMENT 'game, minis, demo, ps3_hd, app, bonus, preproduction, unverified, ps1, nonstandard',
	key_serial char(9) CHARACTER SET latin1 NOT NULL COMMENT 'The serial that names it: US, EU, JP; disc before PSN',
	serial_count smallint(5) unsigned NOT NULL,
	created_at datetime NOT NULL,
	PRIMARY KEY (id_release)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS game_release_serials (
	serial char(9) CHARACTER SET latin1 NOT NULL,
	id_release int(10) unsigned NOT NULL,
	kind varchar(16) CHARACTER SET ascii NOT NULL,
	source varchar(16) CHARACTER SET ascii NOT NULL COMMENT 'What joined it: aemu, gamefaqs, redump-title, reported-title, families, override, single',
	PRIMARY KEY (serial),
	KEY id_release (id_release)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS game_release_redirects (
	id_old int(10) unsigned NOT NULL,
	id_release int(10) unsigned NULL DEFAULT NULL COMMENT 'NULL: its serials are gone',
	created_at datetime NOT NULL,
	PRIMARY KEY (id_old)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 2026-12-27: links from releases to other places (lib/gamelinks.js): Wikidata and what it links (Wikipedia, GameFAQs, MobyGames, IGDB),
-- forum threads.  Rebuilt completely by `tools/gamedb links write` (and after `build`); hand links/suppressions in data/game-overrides.json.
CREATE TABLE IF NOT EXISTS game_release_links (
	id_link int(10) unsigned NOT NULL AUTO_INCREMENT,
	id_release int(10) unsigned NOT NULL,
	type varchar(16) CHARACTER SET ascii NOT NULL COMMENT 'wikidata, wikipedia, gamefaqs, mobygames, igdb, forum',
	subtype varchar(16) CHARACTER SET ascii NULL DEFAULT NULL COMMENT 'forum: compat, cheats, textures, adhoc, discussion',
	target varchar(255) NOT NULL COMMENT 'URL; Wikidata Q-id; forum thread id',
	label varchar(255) NULL DEFAULT NULL COMMENT 'thread subject, item label',
	source varchar(16) CHARACTER SET ascii NOT NULL COMMENT 'wikidata, forum-serial, forum-title, manual',
	views int(10) unsigned NULL DEFAULT NULL COMMENT 'forum thread views when built',
	updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id_link),
	KEY id_release (id_release),
	KEY type_target (type, target(16)) COMMENT 'forum plugin ppgame: thread -> games'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 2026-12-27: one category per release (lib/gamecategories.js), rewritten by `tools/gamedb categories write` and after `build`.
ALTER TABLE game_releases
	ADD COLUMN category varchar(16) CHARACTER SET ascii NULL DEFAULT NULL COMMENT 'lib/gamecategories.js CATEGORIES',
	ADD COLUMN category_source varchar(8) CHARACTER SET ascii NULL DEFAULT NULL COMMENT 'manual, kind, genres, wikidata, title (demo -> full game)',
	ADD COLUMN developer varchar(255) NULL DEFAULT NULL COMMENT 'Wikidata P178, comma-separated',
	ADD COLUMN publisher varchar(255) NULL DEFAULT NULL COMMENT 'Wikidata P123, comma-separated',
	ADD COLUMN engine varchar(255) NULL DEFAULT NULL COMMENT 'Wikidata P408 (game engine), comma-separated',
	ADD KEY category (category);

-- 2026-12-29: feature flags per release (lib/gamefeatures.js, data/game-features.tsv), rewritten by `tools/gamedb features write` and after `build`.
CREATE TABLE IF NOT EXISTS game_release_features (
	id_release int(10) unsigned NOT NULL,
	feature varchar(32) CHARACTER SET ascii NOT NULL COMMENT 'lib/gamefeatures.js FEATURES',
	note varchar(255) NULL DEFAULT NULL,
	source varchar(32) CHARACTER SET ascii NOT NULL COMMENT 'where the flag came from: lifewire, feature-map, manual ...',
	PRIMARY KEY (id_release, feature),
	KEY feature (feature)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
