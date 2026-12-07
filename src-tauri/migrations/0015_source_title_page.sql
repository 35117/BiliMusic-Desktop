-- 分 P 序号随标题上下文一起缓存，用来剥掉「02 歌名」这类音轨号。
ALTER TABLE source_title_cache ADD COLUMN part_page INTEGER;
