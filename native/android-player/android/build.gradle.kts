plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
    id("org.jlleitschuh.gradle.ktlint") version "14.2.0"
}
android {
    namespace = "app.bilimusic.player"
    compileSdk = 36
    defaultConfig {
        minSdk = 26
        consumerProguardFiles("proguard-rules.pro")
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    kotlinOptions { jvmTarget = "1.8" }
    testOptions { unitTests.isIncludeAndroidResources = true }
}
dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("com.fasterxml.jackson.core:jackson-databind:2.15.3")
    testImplementation("org.robolectric:robolectric:4.16.1")
    implementation("androidx.documentfile:documentfile:1.0.0")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.media3:media3-session:1.9.4")
    implementation("androidx.media3:media3-exoplayer:1.9.4")
    implementation(project(":tauri-android"))
}
// Robolectric downloads its Android runtime jars at test time. Maven Central answers
// 429 to the shared GitHub runner IPs, so fetch them from Google's mirror instead;
// the Android workflow also caches the downloaded jars between runs.
tasks.withType<Test>().configureEach {
    systemProperty("robolectric.dependency.repo.url", "https://maven-central.storage-download.googleapis.com/maven2/")
}
// ktlint runs the official Kotlin style (`ktlint_official`) with the Android
// rule set. Run it with:
//   ./gradlew :tauri-plugin-android-player:ktlintCheck
ktlint {
    version.set("1.8.0")
    android.set(true)
}
