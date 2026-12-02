# The Rust plugin loader and argument parser reference these classes/members by name.
-keep class app.bilimusic.player.** { *; }
-keepattributes RuntimeVisibleAnnotations,AnnotationDefault

# Keep the entry points used to verify the release playback pipeline.
# R8 still optimizes their implementations and shrinks unused Media3 features.
-keep,allowoptimization class androidx.media3.exoplayer.ExoPlayer { }
-keep,allowoptimization class androidx.media3.extractor.mp4.FragmentedMp4Extractor { }
-keep,allowoptimization class androidx.media3.extractor.flac.FlacExtractor { }
-keep,allowoptimization class androidx.media3.datasource.DefaultHttpDataSource { }
