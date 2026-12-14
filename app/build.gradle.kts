plugins { id("com.android.application") }

// Where the app looks for updates. Set in gradle.properties.
val updateBase: String = (project.findProperty("updateBase") as String?) ?: ""

android {
    namespace = "com.stockpaper.app"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.stockpaper.app"
        minSdk = 24
        targetSdk = 35
        versionCode = 3
        versionName = "0.3"
        buildConfigField("String", "UPDATE_BASE", "\"$updateBase\"")
    }
    buildFeatures { buildConfig = true }
    buildTypes {
        release { isMinifyEnabled = false }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.core:core:1.13.1")
}
